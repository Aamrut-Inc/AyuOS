import type { SQL } from "bun";
import { loadCatalog, type Measure } from "./catalog";
import { computeFlags, fmtValue, withUnit, type Flag, type MetricSummary, type WindowSummary } from "./flags";
import type { DoctorSpec } from "./ingredients";
import { MIN_DAYS, RANGES, SPO2_LOW_NIGHT, SPO2_MEASURES } from "./ranges";

// Code collects the data: for every measure AyuOS has (catalog.ts), one value
// per day for the last 365 days, the 90-day summaries and the flags. The AI
// gets `forAi` only (summaries, never raw readings), picks the measures and
// designs the charts; code then draws them from these series.

export interface DayValue {
  day: string;
  value: number;
}

// The chart designs the AI may ask for (checked in design.ts).
export const CHART_OPTIONS = {
  kinds: {
    daily_trend: "one dot per day plus a rolling-average line; up to 2 measures with the same unit",
    weekly_bars: "one bar per week (the week's average); 1 measure"
  },
  span_days: [90, 180, 365],
  average_days: [7, 14, 30],
  charts: "3 to 4",
  min_days_with_data: 14
};

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

function summarise(values: DayValue[], from: string, to: string): WindowSummary {
  const vs = values.filter((v) => v.day >= from && v.day <= to).map((v) => v.value);
  return {
    from,
    to,
    days: vs.length,
    mean: vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null,
    min: vs.length ? Math.min(...vs) : null,
    max: vs.length ? Math.max(...vs) : null
  };
}

export interface PacketData {
  doctor: DoctorSpec;
  reason: string;
  today: string;
  current: { from: string; to: string };
  previous: { from: string; to: string };
  yearFrom: string;
  measures: Measure[];
  series: Record<string, DayValue[]>;
  summaries: MetricSummary[];
  flags: Flag[];
  profile: { age: number | null; sex: string | null };
  sources: { name: string; lastSync: string | null }[];
  // Single readings that can't be charted (weight).
  singles: { id: string; name: string; value: string; day: string }[];
}

export async function collectPacketData(sql: SQL, doctor: DoctorSpec, reason: string): Promise<PacketData> {
  const [{ today }] = await sql`SELECT agent.local_day(now())::text AS today`;
  // The last full day: today is still in progress.
  const to = addDays(today, -1);
  const current = { from: addDays(to, -89), to };
  const previous = { from: addDays(to, -179), to: addDays(to, -90) };
  const yearFrom = addDays(to, -364);

  const measures = await loadCatalog(sql);
  const series: Record<string, DayValue[]> = {};
  const summaries: MetricSummary[] = [];
  for (const m of measures) {
    const values = (await m.read(sql, yearFrom)).filter((v) => v.day <= to);
    series[m.id] = values;
    const s: MetricSummary = {
      id: m.id, name: m.name, unit: m.unit, decimals: m.decimals, hoursMinutes: m.hoursMinutes,
      current: summarise(values, current.from, current.to),
      previous: summarise(values, previous.from, previous.to),
      latest: values.at(-1) ?? null
    };
    if (SPO2_MEASURES.has(m.id)) {
      const nights = values.filter((v) => v.day >= current.from && v.day <= current.to);
      s.lowNights = { count: nights.filter((v) => v.value < SPO2_LOW_NIGHT).length, of: nights.length };
    }
    summaries.push(s);
  }

  const [profile] = await sql`SELECT age_years, recorded_sex FROM agent.v_profile`;
  const syncs = await sql`
    SELECT job, max(finished_at) AS at FROM ops.sync_runs
    WHERE status = 'success' AND job LIKE 'wearables-%' GROUP BY job ORDER BY job`;
  const providers = new Set(measures.map((m) => m.provider));
  const label: Record<string, string> = { oura: "Oura ring", whoop: "Whoop", libre: "FreeStyle Libre", dexcom: "Dexcom", apple_health: "Apple Health" };
  const sources = [...providers].map((p) => {
    const row = (syncs as any[]).find((r) => r.job === `wearables-${p}`);
    return { name: label[p] ?? p, lastSync: row?.at ? new Date(row.at).toISOString() : null };
  });
  const weight = await sql`
    SELECT value, agent.local_day(ts)::text AS day FROM timeseries.readings
    WHERE metric_type = 'weight' AND ts > now() - interval '180 days' ORDER BY ts DESC LIMIT 1`;

  return {
    doctor,
    reason,
    today,
    current,
    previous,
    yearFrom,
    measures,
    series,
    summaries,
    flags: computeFlags(summaries),
    profile: { age: profile?.age_years ?? null, sex: profile?.recorded_sex ?? null },
    sources,
    singles: weight.length ? [{ id: "single:weight", name: "Weight", value: `${Number(weight[0].value).toFixed(1)} kg`, day: weight[0].day }] : []
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function niceDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export const nicePeriod = (p: { from: string; to: string }) => `${niceDay(p.from)} – ${niceDay(p.to)}`;

// What the AI receives: the doctor type, the reason, a summary of every
// measure with display strings, the flags, the chart options and what's
// missing. No name, birth date or raw readings.
export function forAi(d: PacketData) {
  return {
    doctor: d.doctor.doctor,
    doctor_focus: d.doctor.focus,
    reason_for_visit: { id: "reason", text: d.reason || "Not given" },
    age_years: d.profile.age ?? "not recorded",
    sex: d.profile.sex ?? "not recorded",
    data_sources: d.sources.map((s) => s.name),
    window_days: 90,
    last_90_days: nicePeriod(d.current),
    previous_90_days: nicePeriod(d.previous),
    measures: d.summaries
      .filter((s) => s.current.days > 0 || s.previous.days > 0)
      .map((s) => {
        const m = d.measures.find((x) => x.id === s.id)!;
        const r = RANGES[s.id];
        const fmt = (v: number | null) => (v === null ? null : withUnit(s, v));
        return {
          id: `metric:${s.id}`,
          name: s.name,
          daily_value: m.how,
          ...(m.note ? { caution: m.note } : {}),
          last_90_days_average: fmt(s.current.mean),
          last_90_days_lowest_day: fmt(s.current.min),
          last_90_days_highest_day: fmt(s.current.max),
          previous_90_days_average: fmt(s.previous.mean),
          days_with_data: `${s.current.days} of 90`,
          days_with_data_last_365: d.series[s.id].length,
          limited_data: s.current.days < MIN_DAYS,
          normal_range: r ? r.label : "no agreed range (trend only)",
          ...(s.lowNights ? { nights_below_92_percent: `${s.lowNights.count} of ${s.lowNights.of}` } : {})
        };
      }),
    flags: d.flags.map((f) => ({ id: f.id, measure: `metric:${f.metric}`, test: f.test, kinds: f.kinds, facts: f.text })),
    chart_options: CHART_OPTIONS,
    single_readings: d.singles.map((s) => ({ id: s.id, name: s.name, value: s.value, date: niceDay(s.day) })),
    not_in_this_packet: d.doctor.notYetIncluded
  };
}
export type AiBundle = ReturnType<typeof forAi>;

export { fmtValue };
