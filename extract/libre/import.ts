import { SQL } from "bun";
import type { PostgresConfig } from "../../load/config";
import { TimeseriesStore } from "../../load/timeseries";
import { recordSystemZone } from "../../agent/jobs/tz-history";
import type { WearableReading } from "../wearables/readings";
import { parseLibreCsv, type DateOrder } from "./parse-csv";

export const LIBRE_PROVIDER = "libre";

// LibreView times are local wall-clock with no zone. Each is placed at the
// instant that agent.local_ts() — which every agent view uses to show times —
// turns back into the same wall-clock time, so a reading taken at 08:00 shows
// as 08:00 even on days spent in another zone (agent.tz_history, built from
// Oura/Whoop offsets).
//
// Found by iterating guess += wanted - local_ts(guess): each step tries
// wanted minus the offset in force at the last guess. Usually one step; a
// time near a zone change can land in the other zone's interval and needs
// more. A time no instant maps to (skipped by an eastward flight or a DST
// jump) gets the latest instant tried, i.e. the offset from before the jump:
// the device was still showing the old zone's time.
const MAX_STEPS = 6;
const wallMs = (local: string) => Date.parse(`${local.replace(" ", "T")}Z`);

export async function localTimesToUtc(sql: SQL, localTimes: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(localTimes)];
  const result = new Map<string, string>();
  if (unique.length === 0) return result;
  // Without a recorded zone, agent.current_tz() is UTC; record the Mac's
  // (a zone the person chose in Settings is kept).
  await recordSystemZone(sql);

  const wanted = unique.map(wallMs);
  const guess = [...wanted]; // step 0: as if UTC, only to read the offset there
  const found: Array<number | null> = wanted.map(() => null);
  const tried: number[][] = wanted.map(() => []);
  let open = unique.map((_, i) => i);
  for (let step = 0; step < MAX_STEPS && open.length; step++) {
    const instants = open.map((i) => new Date(guess[i]).toISOString());
    const rows = await sql`
      SELECT agent.local_ts(t::timestamptz)::text AS wall
      FROM jsonb_array_elements_text(${JSON.stringify(instants)}::text::jsonb) WITH ORDINALITY AS x(t, n)
      ORDER BY n
    `;
    const next: number[] = [];
    open.forEach((i, k) => {
      const diff = wanted[i] - wallMs(rows[k].wall);
      if (diff === 0) {
        found[i] = guess[i];
        return;
      }
      guess[i] += diff;
      tried[i].push(guess[i]);
      next.push(i);
    });
    open = next;
  }
  unique.forEach((local, i) => result.set(local, new Date(found[i] ?? Math.max(...tried[i])).toISOString()));
  return result;
}

// A LibreView export holds everything the account has between its first and
// last row, so it replaces what earlier uploads stored for that span of
// device time. Matching on device time, not ts, matters: ts depends on
// agent.tz_history, which is rebuilt as wearable data arrives, so the same
// CSV row uploaded twice can land on a different instant. Runs after the new
// rows are in, so a failure can leave a duplicate but never lose a reading.
async function dropReplacedReadings(config: PostgresConfig, userId: string, readings: WearableReading[], first: string, last: string): Promise<void> {
  const keep = readings.map((r) => ({ m: r.metricType, t: r.ts }));
  const sql = new SQL(config.connectionString);
  try {
    await sql`
      DELETE FROM timeseries.readings r
      USING (
        -- Anti-join on the primary key: rows in the span the new file didn't write.
        SELECT r2.metric_type, r2.ts
        FROM timeseries.readings r2
        LEFT JOIN jsonb_to_recordset(${JSON.stringify(keep)}::text::jsonb) AS k(m text, t timestamptz)
          ON k.m = r2.metric_type AND k.t = r2.ts
        WHERE r2.user_id = ${userId} AND r2.source_provider = ${LIBRE_PROVIDER}
          AND r2.source_local_ts BETWEEN ${first}::timestamp AND ${last}::timestamp
          AND k.m IS NULL
      ) stale
      WHERE r.user_id = ${userId} AND r.source_provider = ${LIBRE_PROVIDER}
        AND r.metric_type = stale.metric_type AND r.ts = stale.ts
    `;
  } finally {
    await sql.close();
  }
}

export interface LibreImportResult {
  stored: number;
  first: string | null;
  last: string | null;
  dateOrder: DateOrder | null;
  badTimestamps: number;
}

export async function importLibreCsv(text: string, userId: string, config: PostgresConfig): Promise<LibreImportResult> {
  const parsed = parseLibreCsv(text);
  if (parsed.readings.length === 0) {
    throw new Error("No readings found in this LibreView export.");
  }

  const sql = new SQL(config.connectionString);
  let utc: Map<string, string>;
  try {
    utc = await localTimesToUtc(sql, parsed.readings.map((r) => r.localTime));
  } finally {
    await sql.close();
  }

  const readings: WearableReading[] = parsed.readings.map((r) => ({
    userId,
    metricType: r.metricType,
    ts: utc.get(r.localTime)!,
    value: r.value,
    unit: r.unit,
    sourceProvider: LIBRE_PROVIDER,
    sourceDevice: r.device,
    context: r.context,
    sourceLocalTs: r.localTime
  }));

  const store = new TimeseriesStore(config);
  try {
    const BATCH_SIZE = 500; // keep bulk INSERT parameter count well under Postgres's limit
    for (let i = 0; i < readings.length; i += BATCH_SIZE) {
      await store.upsertReadings(readings.slice(i, i + BATCH_SIZE));
    }
  } finally {
    await store.close();
  }
  const sorted = parsed.readings.map((r) => r.localTime).sort();
  await dropReplacedReadings(config, userId, readings, sorted[0], sorted.at(-1)!);

  return {
    stored: readings.length,
    first: sorted[0] ?? null,
    last: sorted.at(-1) ?? null,
    dateOrder: parsed.dateOrder,
    badTimestamps: parsed.badTimestamps
  };
}
