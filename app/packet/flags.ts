import { CHANGE_RULES, MIN_DAYS, RANGES, SPO2_LOW_NIGHT, SPO2_LOW_NIGHT_SHARE, URGENT_RULES } from "./ranges";

// The packet's flags, computed in code from 90-day summaries (no AI, no
// database: pure functions, tested in flags.test.ts).

export interface WindowSummary {
  from: string; // YYYY-MM-DD
  to: string;
  days: number; // days with a value
  mean: number | null;
  min: number | null;
  max: number | null;
}

export interface MetricSummary {
  id: string; // measure id, "<provider>:<metric_type>"
  name: string;
  unit: string; // display unit
  decimals: number;
  hoursMinutes: boolean; // shown as "7 h 5 min" (value in hours)
  current: WindowSummary;
  previous: WindowSummary;
  latest: { day: string; value: number } | null;
  // Nightly SpO2 only: nights below SPO2_LOW_NIGHT in the current window.
  lowNights?: { count: number; of: number };
}

export type FlagKind = "urgent" | "out_of_range" | "low_nights" | "changed";

export interface Flag {
  id: string; // "flag:oura:steps"
  metric: string;
  kinds: FlagKind[];
  test: string; // the metric's name
  text: string; // one line, written by code
}

const KIND_ORDER: FlagKind[] = ["urgent", "out_of_range", "low_nights", "changed"];

export interface Format {
  decimals: number;
  hoursMinutes: boolean;
  unit: string;
}

export function fmtValue(f: Pick<Format, "decimals" | "hoursMinutes">, v: number): string {
  if (f.hoursMinutes) {
    let h = Math.floor(v);
    let m = Math.round((v - h) * 60);
    if (m === 60) {
      h += 1;
      m = 0;
    }
    return `${h} h ${m} min`;
  }
  const r = Number(v.toFixed(f.decimals));
  return f.decimals === 0 ? Math.round(r).toLocaleString("en-US") : r.toLocaleString("en-US", { minimumFractionDigits: f.decimals, maximumFractionDigits: f.decimals });
}

export function withUnit(f: Format, v: number): string {
  const n = fmtValue(f, v);
  if (f.hoursMinutes) return n;
  if (f.unit === "%") return `${n}%`;
  if (f.unit === "°C") return `${v > 0 ? "+" : ""}${n} °C`;
  return f.unit ? `${n} ${f.unit}` : n;
}

// The change in the direction the rule calls worse, or null.
export function worseChange(s: MetricSummary): { delta: number; relative: number } | null {
  const rule = CHANGE_RULES[s.id];
  const now = s.current.mean;
  const before = s.previous.mean;
  if (!rule || now === null || before === null || s.current.days < MIN_DAYS || s.previous.days < MIN_DAYS) return null;
  const delta = now - before;
  const relative = before !== 0 ? delta / Math.abs(before) : 0;
  const amount = rule.relative ? relative : delta;
  const worse = rule.worse === "up" ? amount >= rule.by : -amount >= rule.by;
  return worse ? { delta, relative } : null;
}

export function computeFlags(summaries: MetricSummary[]): Flag[] {
  const flags: Flag[] = [];
  for (const s of summaries) {
    const mean = s.current.mean;
    if (mean === null || s.current.days === 0) continue;
    const kinds: FlagKind[] = [];
    const parts: string[] = [];
    const period = `over the last 90 days`;

    const urgent = URGENT_RULES[s.id];
    if (urgent && ((urgent.below !== undefined && mean < urgent.below) || (urgent.above !== undefined && mean > urgent.above))) {
      kinds.push("urgent");
    }

    const range = RANGES[s.id];
    if (range && ((range.low !== null && mean < range.low) || (range.high !== null && mean > range.high))) {
      kinds.push("out_of_range");
      parts.push(`Average ${withUnit(s, mean)} ${period} (range ${range.label})`);
    }

    if (s.lowNights && s.lowNights.of > 0 && s.lowNights.count / s.lowNights.of > SPO2_LOW_NIGHT_SHARE) {
      kinds.push("low_nights");
      const pct = Math.round((100 * s.lowNights.count) / s.lowNights.of);
      parts.push(`Below ${SPO2_LOW_NIGHT}% on ${s.lowNights.count} of ${s.lowNights.of} nights (${pct}%)`);
    }

    const change = worseChange(s);
    if (change && s.previous.mean !== null) {
      kinds.push("changed");
      const dir = change.delta > 0 ? "up" : "down";
      const lead = parts.length ? "" : `Average ${withUnit(s, mean)} ${period}, `;
      parts.push(`${lead}${dir} from ${withUnit(s, s.previous.mean)} in the 90 days before`);
    }

    if (kinds.includes("urgent") && parts.length === 0) parts.push(`Average ${withUnit(s, mean)} ${period}`);
    if (kinds.length) {
      kinds.sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
      flags.push({ id: `flag:${s.id}`, metric: s.id, kinds, test: s.name, text: parts.join("; ") });
    }
  }
  return flags.sort((a, b) => KIND_ORDER.indexOf(a.kinds[0]) - KIND_ORDER.indexOf(b.kinds[0]));
}

export function urgentFindings(flags: Flag[]): string[] {
  return flags
    .filter((f) => f.kinds.includes("urgent"))
    .map((f) => `${f.test}: ${URGENT_RULES[f.metric]?.text ?? f.text}`);
}

export const KIND_LABEL: Record<FlagKind, string> = {
  urgent: "Urgent",
  out_of_range: "Out of range",
  low_nights: "Low nights",
  changed: "Changed"
};
