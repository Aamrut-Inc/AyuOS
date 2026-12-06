import { SQL } from "bun";
import type { PostgresConfig } from "../../load/config";
import { TimeseriesStore } from "../../load/timeseries";
import { isValidTimeZone } from "../../agent/context/timezone";
import type { WearableReading } from "../wearables/readings";
import { parseLibreCsv, type DateOrder } from "./parse-csv";

export const LIBRE_PROVIDER = "libre";

// LibreView times are the phone's/reader's wall-clock time with no zone, and
// nothing else in AyuOS knows the phone's zone: agent.tz_history is built
// from Oura/Whoop, which people often leave set to a different zone. So the
// person names the zone at upload (defaulting to this Mac's) and every time
// in the file is read in it, DST included. A wall-clock time skipped by a DST
// jump is read with the offset from before the jump (Postgres' rule).
export async function localTimesToUtc(sql: SQL, localTimes: string[], zone: string): Promise<Map<string, string>> {
  if (!isValidTimeZone(zone)) throw new Error(`Unknown time zone: ${zone}`);
  const unique = [...new Set(localTimes)];
  const result = new Map<string, string>();
  if (unique.length === 0) return result;
  const rows = await sql`
    SELECT l AS local, l::timestamp AT TIME ZONE ${zone} AS utc
    FROM jsonb_array_elements_text(${JSON.stringify(unique)}::text::jsonb) AS l
  `;
  for (const row of rows) result.set(row.local, new Date(row.utc).toISOString());
  return result;
}

// A LibreView export holds everything the account has between its first and
// last row, so it replaces what earlier uploads stored for that span of
// device time. Matching on device time, not ts, matters: the same CSV row
// uploaded again with a different zone lands on a different instant. Runs
// after the new rows are in, so a failure can leave a duplicate but never lose a reading.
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
  zone: string;
}

export async function importLibreCsv(text: string, userId: string, config: PostgresConfig, zone: string): Promise<LibreImportResult> {
  const parsed = parseLibreCsv(text);
  if (parsed.readings.length === 0) {
    throw new Error("No readings found in this LibreView export.");
  }

  const sql = new SQL(config.connectionString);
  let utc: Map<string, string>;
  try {
    utc = await localTimesToUtc(sql, parsed.readings.map((r) => r.localTime), zone);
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
    badTimestamps: parsed.badTimestamps,
    zone
  };
}
