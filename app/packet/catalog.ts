import type { SQL } from "bun";

// The measures GPT may choose for a packet, and, for each, how code turns
// the stored readings into one value per day. GPT picks and designs; it never
// computes. Built from AyuOS's metric catalog (agent.metric_catalog) and what
// actually has data in the last 180 days.

export interface Measure {
  id: string; // "<provider>:<metric_type>"
  provider: string;
  metric: string;
  name: string;
  unit: string; // display unit: "bpm", "%", "min", "h", "steps", ...
  decimals: number;
  hoursMinutes: boolean; // shown as "7 h 5 min"
  how: string; // how the daily value is made, for GPT and the packet
  note: string | null; // the catalog's caution (provider score, CGM lag, ...)
  days180: number;
  read: (sql: SQL, from: string) => Promise<{ day: string; value: number }[]>;
}

// Excluded: device/housekeeping values, raw sub-day samples, targets,
// ordinal levels and the many Oura sub-scores (their main scores stay).
const SKIP = /^(ring_battery_level|met|activity_class|sleep_stage|sleep_movement|distance_to_target|target_distance|target_energy|optimal_bedtime_.*|.*_delta|.*_contributor_.*|heart_rate_variability_sdnn|session_.*|resilience_level|stress_day_summary|workout_intensity|inactivity_alerts|.*met_minutes|non_wear_time)$/;

// Main-sleep values per night come from v_sleep_nights (naps left out).
const SLEEP_COLUMN: Record<string, { col: string; unit: string; scale: number; decimals: number; hm?: boolean }> = {
  sleep_total_duration: { col: "total_sleep_s", unit: "h", scale: 1 / 3600, decimals: 1, hm: true },
  sleep_time_in_bed: { col: "time_in_bed_s", unit: "h", scale: 1 / 3600, decimals: 1, hm: true },
  sleep_deep_duration: { col: "deep_s", unit: "min", scale: 1 / 60, decimals: 0 },
  sleep_rem_duration: { col: "rem_s", unit: "min", scale: 1 / 60, decimals: 0 },
  sleep_light_duration: { col: "light_s", unit: "min", scale: 1 / 60, decimals: 0 },
  sleep_awake_time: { col: "awake_s", unit: "min", scale: 1 / 60, decimals: 0 },
  sleep_latency: { col: "latency_s", unit: "min", scale: 1 / 60, decimals: 0 },
  sleep_efficiency: { col: "oura_efficiency_pct", unit: "%", scale: 1, decimals: 0 },
  sleep_average_heart_rate: { col: "average_heart_rate", unit: "bpm", scale: 1, decimals: 0 },
  sleep_lowest_heart_rate: { col: "lowest_heart_rate", unit: "bpm", scale: 1, decimals: 0 },
  sleep_average_hrv: { col: "oura_average_hrv_ms", unit: "ms", scale: 1, decimals: 0 },
  sleep_respiratory_rate: { col: "respiratory_rate", unit: "/min", scale: 1, decimals: 1 }
};

function displayUnit(canonical: string, metric: string): { unit: string; scale: number; decimals: number } {
  switch (canonical) {
    case "s": return { unit: "min", scale: 1 / 60, decimals: 0 };
    case "percent": return { unit: "%", scale: 1, decimals: metric === "oxygen_saturation" ? 1 : 0 };
    case "celsius": return { unit: "°C", scale: 1, decimals: 2 };
    case "meters": return { unit: "km", scale: 1 / 1000, decimals: 1 };
    case "count": return { unit: metric === "steps" ? "steps" : "", scale: 1, decimals: 0 };
    case "breaths/min": return { unit: "/min", scale: 1, decimals: 1 };
    case "score": return { unit: "points", scale: 1, decimals: 0 };
    case "mg/dL": return { unit: "mg/dL", scale: 1, decimals: 0 };
    default: return { unit: canonical, scale: 1, decimals: 1 };
  }
}

const rowsToValues = (rows: any[], scale: number) =>
  rows.map((r) => ({ day: String(r.day), value: Number(r.v) * scale })).filter((r) => Number.isFinite(r.value));

export async function loadCatalog(sql: SQL): Promise<Measure[]> {
  const rows = await sql`
    SELECT c.source_provider AS provider, c.metric_type AS metric, c.display_name, c.unit_canonical, c.value_kind, c.cautions,
           count(d.local_day)::int AS days
    FROM agent.metric_catalog c
    JOIN agent.v_wearable_daily d ON d.source_provider = c.source_provider AND d.metric_type = c.metric_type
    WHERE NOT d.is_sync_time AND d.local_day > agent.local_day(now()) - 180
    GROUP BY 1, 2, 3, 4, 5, 6
    ORDER BY 1, 2`;

  const out: Measure[] = [];
  for (const r of rows as any[]) {
    if (SKIP.test(r.metric) || r.value_kind === "ordinal") continue;
    const provider: string = r.provider;
    const metric: string = r.metric;
    const id = `${provider}:${metric}`;
    const sleep = provider === "oura" ? SLEEP_COLUMN[metric] : undefined;
    if (sleep) {
      out.push({
        id, provider, metric, name: r.display_name, unit: sleep.unit, decimals: sleep.decimals, hoursMinutes: !!sleep.hm,
        how: "main sleep each night (naps left out)", note: r.cautions, days180: r.days,
        read: async (sql, from) =>
          rowsToValues(await sql.unsafe(`SELECT day::text AS day, ${sleep.col} AS v FROM agent.v_sleep_nights WHERE provider = 'oura' AND day >= $1::date AND ${sleep.col} IS NOT NULL ORDER BY day`, [from]), sleep.scale)
      });
      continue;
    }
    const u = displayUnit(r.unit_canonical, metric);
    // Daily totals for steps and daily values; the day's mean for samples and
    // scores; workouts add up per day.
    const agg = r.value_kind === "continuous_sample" || r.value_kind === "score" ? "mean" : r.value_kind === "per_session" ? "sum" : "max";
    const how =
      agg === "mean" ? (r.value_kind === "score" ? "the provider's daily score" : "average of the day's readings")
        : agg === "sum" ? "total for the day, on days with a workout"
        : "the day's value";
    // A day with 0 steps, distance or energy is a day the device wasn't worn.
    const dropZero = /^(steps|distance_walking_running|energy|total_energy)$/.test(metric);
    out.push({
      id, provider, metric, name: r.display_name, unit: u.unit, decimals: u.decimals, hoursMinutes: false, how, note: r.cautions, days180: r.days,
      read: async (sql, from) =>
        rowsToValues(
          await sql.unsafe(
            `SELECT local_day::text AS day, ${agg} AS v FROM agent.v_wearable_daily
             WHERE source_provider = $1 AND metric_type = $2 AND NOT is_sync_time AND local_day >= $3::date${dropZero ? ` AND ${agg} > 0` : ""} ORDER BY local_day`,
            [provider, metric, from]
          ),
          u.scale
        )
    });
  }

  // Derived: active time = medium + high activity time (Oura).
  if (out.some((m) => m.id === "oura:medium_activity_time")) {
    const days = out.find((m) => m.id === "oura:medium_activity_time")!.days180;
    out.push({
      id: "oura:active_time", provider: "oura", metric: "active_time", name: "Active time, medium + high (Oura)", unit: "min", decimals: 0, hoursMinutes: false,
      how: "minutes of medium and high activity in the day", note: null, days180: days,
      read: async (sql, from) =>
        rowsToValues(
          await sql`SELECT local_day::text AS day, sum(max) AS v FROM agent.v_wearable_daily
            WHERE source_provider = 'oura' AND metric_type IN ('medium_activity_time', 'high_activity_time') AND NOT is_sync_time AND local_day >= ${from}::date
            GROUP BY local_day ORDER BY local_day`,
          1 / 60
        )
    });
  }
  return out;
}

// What GPT sees of the catalog.
export function catalogForAi(measures: Measure[]) {
  return measures.map((m) => ({
    id: m.id,
    name: m.name,
    unit: m.unit,
    daily_value: m.how,
    days_with_data_last_180: m.days180,
    ...(m.note ? { caution: m.note } : {})
  }));
}
