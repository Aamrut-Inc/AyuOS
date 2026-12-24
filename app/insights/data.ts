import type { SQL } from "bun";
import { DAY_MS, dayMs, dayStr } from "./stats";

// Everything the charts page needs, read in one go through the agent views
// (the same cleaned-up views Ask AI uses). Times come back as local wall
// clock in ms (see stats.ts); days as YYYY-MM-DD strings.

export const CGM_PROVIDERS = ["dexcom", "libre", "apple_health"] as const;

export interface GlucoseData {
  provider: string;
  lastT: number;
  // Last 14 days of readings before lastT.
  readings: { t: number; v: number }[];
  // Insulin, carbs and fingersticks logged in the same 14 days.
  events: { t: number; kind: "insulin_dose" | "carbs_intake" | "blood_glucose"; value: number; unit: string; context: string | null }[];
  // Last 12 weeks, Monday-start.
  // Counts of readings: in 70–180, below 70, above 180, all.
  weeks: { week: string; inRange: number; low: number; high: number; n: number; days: number }[];
  // Per local day, for streaks and the weekly lows/highs.
  days: { day: string; inRange: number; low: number; high: number; n: number }[];
}

export interface LabSeries {
  key: string;
  name: string;
  unit: string | null;
  points: { date: string; value: number; refLow: number | null; refHigh: number | null; source: string }[];
}

export interface SleepNight {
  day: string;
  hours: number;
  score: number | null;
}

export interface HeartDay {
  day: string;
  rhr: number | null;
  hrv: number | null;
}

export interface InsightsData {
  today: string;
  glucose: GlucoseData | null;
  labs: LabSeries[];
  sleep: Record<string, SleepNight[]>;
  heart: Record<string, HeartDay[]>;
  steps: { day: string; steps: number }[];
  // Days with any wearable data at all, and which sources have data.
  daysOnRecord: number;
  sources: string[];
}

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadInsightsData(sql: SQL): Promise<InsightsData> {
  const [{ today }] = await sql`SELECT agent.local_day(now())::text AS today`;

  const [glucose, labs, sleep, heart, steps, record] = await Promise.all([
    loadGlucose(sql),
    loadLabs(sql),
    loadSleep(sql),
    loadHeart(sql),
    sql`
      SELECT local_day::text AS day, max(max) AS steps
      FROM agent.v_wearable_daily
      WHERE metric_type = 'steps' AND NOT is_sync_time AND max > 0
      GROUP BY local_day ORDER BY local_day`,
    sql`
      SELECT count(DISTINCT local_day)::int AS days, array_agg(DISTINCT source_provider) AS sources
      FROM agent.v_wearable_daily WHERE NOT is_sync_time`
  ]);

  const sources = new Set<string>((record[0]?.sources as string[] | null) ?? []);
  if (labs.length) sources.add("labs");
  const [{ hospitals }] = await sql`SELECT count(*)::int AS hospitals FROM ops.ehr_connections`;
  if (hospitals > 0) sources.add("hospital");

  return {
    today,
    glucose,
    labs,
    sleep,
    heart,
    steps: steps.map((r: any) => ({ day: r.day, steps: Number(r.steps) })),
    daysOnRecord: record[0]?.days ?? 0,
    sources: [...sources]
  };
}

async function loadGlucose(sql: SQL): Promise<GlucoseData | null> {
  // One CGM source, never a blend: the same sensor often reaches AyuOS twice
  // (Dexcom direct and via Apple Health). The one with the newest day wins.
  const pick = await sql`
    SELECT source_provider, max(local_day) AS last_day, count(*) AS days
    FROM agent.v_wearable_daily
    WHERE metric_type = 'cgm_glucose' AND source_provider IN ${sql(CGM_PROVIDERS as unknown as string[])}
    GROUP BY source_provider
    ORDER BY max(local_day) DESC, count(*) DESC
    LIMIT 1`;
  if (pick.length === 0) return null;
  const provider: string = pick[0].source_provider;

  const [last] = await sql`
    SELECT max(ts) AS ts, (extract(epoch FROM agent.local_ts(max(ts))) * 1000)::float8 AS t
    FROM timeseries.readings WHERE metric_type = 'cgm_glucose' AND source_provider = ${provider}`;
  if (!last?.ts) return null;
  const lastTs = new Date(last.ts);

  const [readings, events, days] = await Promise.all([
    sql`
      SELECT (extract(epoch FROM agent.local_ts(ts)) * 1000)::float8 AS t, value
      FROM timeseries.readings
      WHERE metric_type = 'cgm_glucose' AND source_provider = ${provider}
        AND ts > ${lastTs}::timestamptz - interval '14 days' AND ts <= ${lastTs}
      ORDER BY ts`,
    sql`
      SELECT (extract(epoch FROM agent.local_ts(ts)) * 1000)::float8 AS t, metric_type, value, unit, context
      FROM timeseries.readings
      WHERE metric_type IN ('insulin_dose', 'carbs_intake', 'blood_glucose') AND source_provider = ${provider}
        AND ts > ${lastTs}::timestamptz - interval '14 days' AND ts <= ${lastTs}
      ORDER BY ts`,
    // Per local day. Readings are first counted in 15-minute UTC blocks so
    // the time-zone lookup runs per block, not per reading: every real UTC
    // offset is a multiple of 15 minutes, so no reading changes day.
    sql`
      WITH blocks AS (
        SELECT date_bin('15 minutes', ts, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS block,
               count(*) FILTER (WHERE value BETWEEN 70 AND 180)::int AS in_range,
               count(*) FILTER (WHERE value < 70)::int AS low,
               count(*) FILTER (WHERE value > 180)::int AS high,
               count(*)::int AS n
        FROM timeseries.readings
        WHERE metric_type = 'cgm_glucose' AND source_provider = ${provider}
          AND ts > ${lastTs}::timestamptz - interval '200 days'
        GROUP BY 1
      )
      SELECT agent.local_ts(block)::date::text AS day, sum(in_range)::int AS in_range,
             sum(low)::int AS low, sum(high)::int AS high, sum(n)::int AS n
      FROM blocks GROUP BY 1 ORDER BY 1`
  ]);

  const dayRows = days.map((r: any) => ({ day: r.day as string, inRange: r.in_range as number, low: r.low as number, high: r.high as number, n: r.n as number }));
  return {
    provider,
    lastT: Number(last.t),
    readings: readings.map((r: any) => ({ t: Number(r.t), v: Number(r.value) })),
    events: events.map((r: any) => ({ t: Number(r.t), kind: r.metric_type, value: Number(r.value), unit: r.unit, context: r.context })),
    weeks: weeksFromDays(dayRows).filter((w) => w.week > dayStr(dayMs(dayRows.at(-1)?.day ?? "2000-01-01") - 12 * 7 * DAY_MS)),
    days: dayRows
  };
}

// Monday-start weeks from per-day counts.
export function weeksFromDays(days: GlucoseData["days"]): GlucoseData["weeks"] {
  const weeks = new Map<string, GlucoseData["weeks"][number]>();
  for (const d of days) {
    const ms = dayMs(d.day);
    const monday = dayStr(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS);
    const w = weeks.get(monday) ?? { week: monday, inRange: 0, low: 0, high: 0, n: 0, days: 0 };
    w.inRange += d.inRange;
    w.low += d.low;
    w.high += d.high;
    w.n += d.n;
    w.days += 1;
    weeks.set(monday, w);
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week));
}

async function loadLabs(sql: SQL): Promise<LabSeries[]> {
  // Hospital results and reviewed lab PDFs together; a PDF copy of a
  // hospital result is left out. Grouped by LOINC code when there is one.
  const rows = await sql`
    SELECT coalesce(loinc_code, lower(test_name)) AS key, test_name, unit, value_num, ref_low, ref_high,
           effective_date::text AS date, source
    FROM agent.v_lab_results
    WHERE value_num IS NOT NULL AND effective_date IS NOT NULL AND possible_duplicate_of IS NULL
    ORDER BY effective_date`;
  const byKey = new Map<string, any[]>();
  for (const r of rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);

  const series: LabSeries[] = [];
  for (const [key, list] of byKey) {
    // Mixed units can't share an axis: keep the most common one.
    const unitCount = new Map<string, number>();
    for (const r of list) unitCount.set(r.unit ?? "", (unitCount.get(r.unit ?? "") ?? 0) + 1);
    const unit = [...unitCount.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const kept = list.filter((r) => (r.unit ?? "") === unit);
    if (new Set(kept.map((r) => r.date)).size < 2) continue;
    series.push({
      key,
      name: kept.at(-1).test_name,
      unit: unit || null,
      points: kept.map((r) => ({ date: r.date, value: Number(r.value_num), refLow: n(r.ref_low), refHigh: n(r.ref_high), source: r.source }))
    });
  }
  return series;
}

async function loadSleep(sql: SQL): Promise<Record<string, SleepNight[]>> {
  const rows = await sql`
    SELECT provider, day::text AS day, total_sleep_s, oura_sleep_score, whoop_performance_pct
    FROM agent.v_sleep_nights
    WHERE total_sleep_s > 0
    ORDER BY day`;
  const out: Record<string, SleepNight[]> = {};
  for (const r of rows) {
    (out[r.provider] ??= []).push({
      day: r.day,
      hours: Number(r.total_sleep_s) / 3600,
      score: n(r.oura_sleep_score ?? r.whoop_performance_pct)
    });
  }
  return out;
}

async function loadHeart(sql: SQL): Promise<Record<string, HeartDay[]>> {
  // Oura's resting heart rate is the lowest in sleep and its HRV the sleep
  // average; Whoop's come with each recovery. Kept per provider: the two
  // measure differently, so they're never merged.
  const [oura, whoop] = await Promise.all([
    sql`
      SELECT day::text AS day, lowest_heart_rate AS rhr, oura_average_hrv_ms AS hrv
      FROM agent.v_sleep_nights
      WHERE provider = 'oura' AND (lowest_heart_rate IS NOT NULL OR oura_average_hrv_ms IS NOT NULL)
      ORDER BY day`,
    sql`
      SELECT day::text AS day, avg(whoop_resting_heart_rate) AS rhr, avg(whoop_hrv_rmssd_ms) AS hrv
      FROM agent.v_recovery_daily
      WHERE provider = 'whoop' AND day IS NOT NULL AND (whoop_resting_heart_rate IS NOT NULL OR whoop_hrv_rmssd_ms IS NOT NULL)
      GROUP BY day ORDER BY day`
  ]);
  const map = (rows: any[]) => rows.map((r) => ({ day: r.day, rhr: n(r.rhr), hrv: n(r.hrv) }));
  const out: Record<string, HeartDay[]> = {};
  if (oura.length) out.oura = map(oura);
  if (whoop.length) out.whoop = map(whoop);
  return out;
}
