// Pure number crunching for the charts page: no database, no HTML, so it can
// be tested on its own. Times are "local wall clock as if it were UTC" in
// milliseconds (what the SQL in data.ts returns), so UTC getters give the
// person's local hour and date.

export const DAY_MS = 86_400_000;

export type Point = [x: number, y: number];

export function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function dayStr(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

// Average of the values in the `windowDays` days ending at each point. Points
// must be sorted by x (a day's ms). Needs at least half the window filled, so
// a lone night after a gap doesn't pose as a trend.
export function rollingMean(points: Point[], windowDays: number): Point[] {
  const out: Point[] = [];
  const need = Math.ceil(windowDays / 2);
  let start = 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    sum += points[i][1];
    while (points[start][0] <= points[i][0] - windowDays * DAY_MS) sum -= points[start++][1];
    const count = i - start + 1;
    if (count >= need) out.push([points[i][0], sum / count]);
  }
  return out;
}

// Linear interpolation between ranks; `sorted` ascending.
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const rank = (sorted.length - 1) * p;
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

// The international consensus glucose ranges (Battelino et al., 2019), mg/dL.
export const GLUCOSE_RANGES = [
  { key: "veryLow", label: "Very low", detail: "below 54", max: 53.999 },
  { key: "low", label: "Low", detail: "54–69", max: 69.999 },
  { key: "inRange", label: "In range", detail: "70–180", max: 180 },
  { key: "high", label: "High", detail: "181–250", max: 250 },
  { key: "veryHigh", label: "Very high", detail: "above 250", max: Infinity }
] as const;

export type RangeKey = (typeof GLUCOSE_RANGES)[number]["key"];

export function timeInRanges(values: number[]): Record<RangeKey, number> {
  const counts: Record<RangeKey, number> = { veryLow: 0, low: 0, inRange: 0, high: 0, veryHigh: 0 };
  for (const v of values) counts[GLUCOSE_RANGES.find((r) => v <= r.max)!.key]++;
  const n = values.length || 1;
  for (const k of Object.keys(counts) as RangeKey[]) counts[k] /= n;
  return counts;
}

// Glucose management indicator: the HbA1c a mean CGM glucose suggests
// (Bergenstal et al., 2018). An estimate, not a lab result.
export function gmi(meanMgdl: number): number {
  return 3.31 + 0.02392 * meanMgdl;
}

export interface ProfileRow {
  hour: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

// The "ambulatory glucose profile": every day laid on top of each other,
// summarised per time-of-day bucket.
export function dailyProfile(readings: { t: number; v: number }[], bucketMinutes = 30): ProfileRow[] {
  const buckets = new Map<number, number[]>();
  for (const r of readings) {
    const minute = Math.floor((((r.t % DAY_MS) + DAY_MS) % DAY_MS) / 60_000);
    const b = Math.floor(minute / bucketMinutes);
    const list = buckets.get(b) ?? [];
    list.push(r.v);
    buckets.set(b, list);
  }
  return [...buckets.entries()]
    .filter(([, values]) => values.length >= 5)
    .sort(([a], [b]) => a - b)
    .map(([b, values]) => {
      const s = values.sort((x, y) => x - y);
      return {
        hour: ((b + 0.5) * bucketMinutes) / 60,
        p5: percentile(s, 0.05),
        p25: percentile(s, 0.25),
        p50: percentile(s, 0.5),
        p75: percentile(s, 0.75),
        p95: percentile(s, 0.95)
      };
    });
}

export interface Streaks {
  longest: number;
  longestEnd: string | null;
  // Only counts when it reaches today or yesterday: an old run isn't current.
  current: number;
}

// Runs of consecutive calendar days that met a goal. A day with no data
// breaks a run, like a day that missed.
export function streaks(days: { day: string; met: boolean }[], today: string): Streaks {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  let longest = 0;
  let longestEnd: string | null = null;
  let run = 0;
  let prev: number | null = null;
  for (const d of sorted) {
    const ms = dayMs(d.day);
    if (!d.met) {
      run = 0;
    } else {
      run = prev !== null && ms - prev === DAY_MS && run > 0 ? run + 1 : 1;
      if (run >= longest) {
        longest = run;
        longestEnd = d.day;
      }
    }
    prev = ms;
  }
  const last = sorted.at(-1);
  const current = last && last.met && dayMs(today) - dayMs(last.day) <= DAY_MS ? run : 0;
  return { longest, longestEnd, current };
}

export interface GlucoseEpisode {
  kind: "low" | "high";
  start: number;
  // First reading back in range, or the last reading out of range if the
  // sensor stopped.
  end: number;
  minutes: number;
  // Lowest reading of a low, highest of a high.
  extreme: number;
  // Reached below 54 (a low) or above 250 (a high).
  severe: boolean;
}

// Spells out of range, after the international consensus on CGM endpoints
// (Battelino et al., 2023): at least 15 minutes below 70 or above 180, and
// it only ends after 15 minutes back in range. A gap in the readings longer
// than `maxGapMinutes` ends a spell too, so a sensor change isn't counted.
export function glucoseEpisodes(
  readings: { t: number; v: number }[],
  opts: { low?: number; high?: number; minMinutes?: number; maxGapMinutes?: number } = {}
): GlucoseEpisode[] {
  const low = opts.low ?? 70;
  const high = opts.high ?? 180;
  const minMs = (opts.minMinutes ?? 15) * 60_000;
  const maxGap = (opts.maxGapMinutes ?? 20) * 60_000;
  const out: GlucoseEpisode[] = [];
  for (const kind of ["low", "high"] as const) {
    const isOut = (v: number) => (kind === "low" ? v < low : v > high);
    const runs: GlucoseEpisode[] = [];
    let cur: GlucoseEpisode | null = null;
    for (let i = 0; i < readings.length; i++) {
      const r = readings[i];
      const next = readings[i + 1];
      if (!isOut(r.v)) continue;
      if (!cur) cur = { kind, start: r.t, end: r.t, minutes: 0, extreme: r.v, severe: false };
      cur.extreme = kind === "low" ? Math.min(cur.extreme, r.v) : Math.max(cur.extreme, r.v);
      const continues = next && next.t - r.t <= maxGap;
      if (continues && isOut(next.v)) continue;
      cur.end = continues ? next.t : r.t;
      runs.push(cur);
      cur = null;
    }
    // Join runs with less than the minimum back in range between them.
    const merged: GlucoseEpisode[] = [];
    for (const run of runs) {
      const prev = merged.at(-1);
      if (prev && run.start - prev.end < minMs && run.start - prev.end <= maxGap) {
        prev.end = run.end;
        prev.extreme = kind === "low" ? Math.min(prev.extreme, run.extreme) : Math.max(prev.extreme, run.extreme);
      } else merged.push({ ...run });
    }
    for (const ep of merged) {
      ep.minutes = Math.round((ep.end - ep.start) / 60_000);
      ep.severe = kind === "low" ? ep.extreme < 54 : ep.extreme > 250;
      if (ep.end - ep.start >= minMs) out.push(ep);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface Deviation {
  day: string;
  value: number;
  // Mean and spread of the `windowDays` days before this one (not including it).
  baseline: number;
  sd: number;
  // value - baseline
  diff: number;
}

// Each day compared with the person's own recent normal: the mean and
// standard deviation of the previous `windowDays` days. Days without enough
// history behind them (`minDays`) are left out rather than guessed.
export function baselineDeviations(rows: { day: string; value: number }[], windowDays = 28, minDays = 14): Deviation[] {
  const out: Deviation[] = [];
  for (let i = 0; i < rows.length; i++) {
    const t = dayMs(rows[i].day);
    const past: number[] = [];
    for (let j = i - 1; j >= 0 && dayMs(rows[j].day) >= t - windowDays * DAY_MS; j--) past.push(rows[j].value);
    if (past.length < minDays) continue;
    const m = mean(past)!;
    const sd = Math.sqrt(past.reduce((a, v) => a + (v - m) ** 2, 0) / (past.length - 1));
    out.push({ day: rows[i].day, value: rows[i].value, baseline: m, sd, diff: rows[i].value - m });
  }
  return out;
}
