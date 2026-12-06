import { SQL } from "bun";
import type { PostgresConfig } from "../../load/config";
import { escapeHtml, icon, layout } from "../pages";
import { CHART_TITLES, chooseCharts, overlapDays, primaryProvider, providerName, type ChartId } from "./choose";
import { loadInsightsData, type InsightsData } from "./data";
import { computeMilestones } from "./milestones";
import { DAY_MS, GLUCOSE_RANGES, dailyProfile, dayMs, gmi, mean, rollingMean, streaks, timeInRanges, type Point } from "./stats";
import { barChart, calendar, hourLabel, legend, lineChart, monthTicks, niceRange, shortDate, stackedBar } from "./svg";

// "My charts": the charts that fit the person's data, chosen in choose.ts,
// with their milestones on top and the charts they could unlock below.

const e = escapeHtml;

const C = {
  brand: "var(--brand)",
  second: "var(--c2)",
  soft: "var(--brand-soft)",
  muted: "var(--muted)",
  inRange: "var(--g-in)",
  band: "var(--g-band)",
  low: "var(--g-low)",
  veryLow: "var(--g-vlow)",
  high: "var(--g-high)",
  veryHigh: "var(--g-vhigh)",
  insulin: "var(--c2)",
  carbs: "var(--warn)",
  fingerstick: "var(--text)"
};

const PROVIDER_COLOR: Record<string, string> = { oura: C.brand, whoop: C.second };

const STYLE = `<style>
  :root { --c2: var(--grad-b); --g-in: var(--grad-a); --g-band: color-mix(in oklch, var(--brand) 9%, transparent); --g-low: var(--g-low-a); --g-vlow: var(--g-vlow-a);
    --cal0: oklch(0.95 0.008 260); --cal1: oklch(0.9 0.04 272); --cal2: var(--brand-mid); --cal3: oklch(0.72 0.12 272); --cal4: var(--brand); }
  @media (prefers-color-scheme: dark) {
    :root { --cal0: oklch(0.3 0.01 260); --cal1: oklch(0.36 0.05 272); --cal2: oklch(0.45 0.08 272); --cal3: oklch(0.58 0.12 272); --cal4: var(--brand); }
  }
  .chart { width: 100%; height: auto; display: block; overflow: visible; }
  .chart text { font-size: 11px; fill: var(--muted); }
  .chart .ylab { text-anchor: end; dominant-baseline: middle; }
  .chart .xlab { text-anchor: middle; }
  .chart .reflab { text-anchor: start; dominant-baseline: middle; font-size: 10px; }
  .chart .grid { stroke: var(--line); stroke-width: 1; }
  .chart .axis { stroke: var(--muted); }
  .chart .ref { stroke: var(--muted); stroke-dasharray: 3 3; stroke-width: 1; }
  .chart.cal { max-width: 460px; }
  .chart.cal .callab { font-size: 9px; }
  .chart .lvl-none { fill: transparent; stroke: var(--line); }
  .chart .lvl0 { fill: var(--cal0); }
  .chart rect[class^="lvl"] { rx: 4px; } .chart .lvl1 { fill: var(--cal1); } .chart .lvl2 { fill: var(--cal2); }
  .chart .lvl3 { fill: var(--cal3); } .chart .lvl4 { fill: var(--cal4); }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12px; color: var(--muted); margin: 6px 0 2px; }
  .legend .sw { display: inline-block; vertical-align: middle; margin-right: 6px; }
  .legend .sw.line { width: 16px; height: 3px; border-radius: 2px; }
  .legend .sw.dot { width: 8px; height: 8px; border-radius: 50%; }
  .legend .sw.box { width: 12px; height: 10px; border-radius: 2px; }
  .why { color: var(--muted); font-size: 13px; margin: 3px 0 16px; }
  .charts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .charts > .card { margin: 0; padding: 22px 24px; }
  .charts > .card.wide { grid-column: span 2; }
  .charts .card h2 { font-size: 18px; font-weight: 500; letter-spacing: -0.02em; margin: 0; }
  .locks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-top: 14px; }
  @media (max-width: 900px) { .charts, .locks { grid-template-columns: minmax(0, 1fr); } .charts > .card.wide { grid-column: auto; } }
  .caption { color: var(--muted); font-size: 12px; margin: 8px 0 0; }
  .stats { display: flex; flex-wrap: wrap; gap: 8px 28px; margin: 4px 0 14px; }
  .stat .v { font-size: 28px; font-weight: 500; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
  .stat .k { color: var(--muted); font-size: 12px; }
  .tirbar { display: flex; height: 16px; border-radius: 999px; overflow: hidden; margin: 6px 0 4px; }
  .tirbar span { display: block; min-width: 2px; }
  .tir-legend { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 4px 12px; font-size: 12px; color: var(--muted); }
  .tir-legend b { color: var(--text); }
  .labs { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 18px; }
  .labs h4 { font-size: 13px; margin: 0; }
  .labs .meta { margin: 0 0 4px; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  @media (max-width: 720px) { .two { grid-template-columns: 1fr; } }
  .two h4 { font-size: 13px; margin: 0 0 2px; }
</style>`;

const pct = (v: number) => (v > 0 && v < 0.005 ? "<1%" : `${Math.round(v * 100)}%`);
const fmt0 = (v: number) => Math.round(v).toLocaleString("en-US");
const fmt1 = (v: number) => (Math.round(v * 10) / 10).toString();
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

// 2:05pm
function clock(t: number): string {
  const d = new Date(t);
  const h = d.getUTCHours();
  return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;
}

function stat(value: string, label: string): string {
  return `<div class="stat"><div class="v">${value}</div><div class="k">${e(label)}</div></div>`;
}

// Daily series for the latest `days` days of data.
function windowed<T extends { day: string }>(rows: T[], days: number): T[] {
  if (rows.length === 0) return rows;
  const last = dayMs(rows.at(-1)!.day);
  return rows.filter((r) => dayMs(r.day) > last - days * DAY_MS);
}

// ---------------------------------------------------------------- glucose

function glucoseDay(data: InsightsData): string {
  const g = data.glucose!;
  const start = g.lastT - DAY_MS;
  const readings = g.readings.filter((r) => r.t > start);
  const points: Point[] = readings.map((r) => [r.t, r.v]);
  const values = readings.map((r) => r.v);
  const latest = readings.at(-1)!;
  const ticks = [];
  for (let t = Math.ceil(start / (3 * 3_600_000)) * 3 * 3_600_000; t <= g.lastT; t += 3 * 3_600_000) {
    ticks.push({ v: t, label: hourLabel(new Date(t).getUTCHours()) });
  }
  const events = g.events.filter((ev) => ev.t > start && ev.kind !== "blood_glucose");
  const fingersticks = g.events.filter((ev) => ev.t > start && ev.kind === "blood_glucose");
  const tir = timeInRanges(values);
  const y = { min: 40, max: Math.max(265, Math.max(...values) + 15), ticks: [70, 180, 250] };
  const chart = lineChart({
    label: "Glucose over the last 24 hours",
    height: 240,
    x: { min: start, max: g.lastT, ticks },
    y,
    bands: [{ from: 70, to: 180, color: C.band }],
    series: [
      { label: "Glucose", color: C.brand, points, gap: 20 * 60_000, width: 2.2 },
      {
        label: "Fingerstick",
        color: C.fingerstick,
        style: "dots",
        width: 4,
        points: fingersticks.map((f) => [f.t, f.value]),
        titles: fingersticks.map((f) => `Fingerstick ${fmt0(f.value)} mg/dL at ${clock(f.t)}`)
      }
    ],
    markers: events.map((ev) => ({
      x: ev.t,
      color: ev.kind === "insulin_dose" ? C.insulin : C.carbs,
      title: `${ev.kind === "insulin_dose" ? "Insulin" : "Carbs"} at ${clock(ev.t)}: ${fmt1(ev.value)} ${ev.unit}${ev.context ? ` (${ev.context})` : ""}`
    }))
  });
  const legendItems: Parameters<typeof legend>[0] = [
    { label: "Glucose", color: C.brand },
    { label: "Target range 70–180", color: C.band, kind: "box" }
  ];
  if (events.some((ev) => ev.kind === "insulin_dose")) legendItems.push({ label: "Insulin", color: C.insulin, kind: "box" });
  if (events.some((ev) => ev.kind === "carbs_intake")) legendItems.push({ label: "Carbs", color: C.carbs, kind: "box" });
  if (fingersticks.length) legendItems.push({ label: "Fingerstick", color: C.fingerstick, kind: "dot" });
  return `<div class="stats">
      ${stat(`${fmt0(latest.v)} <small>mg/dL</small>`, `latest, ${shortDate(isoDay(latest.t))} at ${clock(latest.t)}`)}
      ${stat(`${Math.round(tir.inRange * 100)}%`, "in range, last 24 h")}
      ${stat(fmt0(mean(values)!), "average mg/dL")}
    </div>${chart}${legend(legendItems)}`;
}

function glucoseProfile(data: InsightsData): string {
  const g = data.glucose!;
  const values = g.readings.map((r) => r.v);
  const avg = mean(values)!;
  const sd = Math.sqrt(mean(values.map((v) => (v - avg) ** 2))!);
  const tir = timeInRanges(values);
  const profile = dailyProfile(g.readings);
  const days = new Set(g.readings.map((r) => isoDay(r.t))).size;
  const first = isoDay(g.readings[0].t);
  const last = isoDay(g.lastT);
  const at = (k: "p5" | "p25" | "p50" | "p75" | "p95") => profile.map((p) => [p.hour, p[k]] as Point);
  const chart = lineChart({
    label: "Typical day of glucose: median and spread by time of day",
    height: 240,
    x: { min: 0, max: 24, ticks: [0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => ({ v: h, label: hourLabel(h) })) },
    y: { min: 40, max: Math.max(265, Math.max(...profile.map((p) => p.p95)) + 15), ticks: [70, 180, 250] },
    bands: [{ from: 70, to: 180, color: C.band }],
    areas: [
      { lower: at("p5"), upper: at("p95"), color: C.brand, opacity: 0.12 },
      { lower: at("p25"), upper: at("p75"), color: C.brand, opacity: 0.28 }
    ],
    series: [{ label: "Median", color: C.brand, points: at("p50"), width: 2.4 }]
  });
  const colors: Record<string, string> = { veryLow: C.veryLow, low: C.low, inRange: C.inRange, high: C.high, veryHigh: C.veryHigh };
  const bar = stackedBar(
    GLUCOSE_RANGES.map((r) => ({ label: r.label, value: tir[r.key], color: colors[r.key], title: `${r.label} (${r.detail}): ${Math.round(tir[r.key] * 100)}%` }))
  );
  const tirLegend = `<div class="tir-legend">${GLUCOSE_RANGES.map(
    (r) => `<span><span class="sw box" style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${colors[r.key]};margin-right:6px"></span>${r.label} <b>${pct(tir[r.key])}</b></span>`
  ).join("")}</div>`;
  return `<div class="stats">
      ${stat(`${Math.round(tir.inRange * 100)}%`, "time in range (goal: over 70%)")}
      ${stat(fmt0(avg), "average mg/dL")}
      ${stat(`${fmt1(gmi(avg))}%`, "estimated A1c (GMI)")}
      ${stat(`${Math.round((100 * sd) / avg)}%`, "variability (goal: under 36%)")}
    </div>
    ${bar}${tirLegend}
    <div style="margin-top:14px">${chart}</div>
    ${legend([
      { label: "Median", color: C.brand },
      { label: "Middle half of readings", color: "color-mix(in srgb, var(--brand) 35%, transparent)", kind: "box" },
      { label: "Most readings (5th–95th percentile)", color: "color-mix(in srgb, var(--brand) 15%, transparent)", kind: "box" }
    ])}
    <p class="caption">${days} days, ${shortDate(first)} to ${shortDate(last)}, ${providerName(g.provider)}. GMI is an estimate from CGM readings, not a lab A1c.</p>`;
}

function glucoseWeeks(data: InsightsData): string {
  const g = data.glucose!;
  const weeks = g.weeks.filter((w) => w.days >= 4);
  return (
    barChart({
      label: "Time in range per week",
      max: 100,
      goal: { value: 70, label: "70% goal" },
      format: (v) => `${v}%`,
      bars: weeks.map((w) => {
        const pct = (100 * w.inRange) / w.n;
        const d = new Date(`${w.week}T00:00:00Z`);
        return {
          label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}`,
          value: pct,
          color: pct >= 70 ? C.inRange : C.high,
          title: `Week of ${shortDate(w.week)}: ${Math.round(pct)}% in range (${w.days} days)`
        };
      })
    }) + `<p class="caption">Each bar is one week, starting Monday. Weeks with fewer than 4 days of readings are left out.</p>`
  );
}

// ---------------------------------------------------------------- labs

function labTrends(data: InsightsData): string {
  // Most-measured tests first; a handful is enough for a glance.
  const labs = [...data.labs].sort((a, b) => b.points.length - a.points.length || b.points.at(-1)!.date.localeCompare(a.points.at(-1)!.date)).slice(0, 6);
  const cells = labs.map((lab) => {
    const pts = lab.points;
    const latest = pts.at(-1)!;
    const refLow = latest.refLow;
    const refHigh = latest.refHigh;
    const xs = pts.map((p) => dayMs(p.date));
    const span = Math.max(xs.at(-1)! - xs[0], 30 * DAY_MS);
    const x = { min: xs[0] - span * 0.06, max: xs.at(-1)! + span * 0.06, ticks: monthTicks(xs[0], xs.at(-1)!).slice(0, 4) };
    if (x.ticks.length === 0) x.ticks = [{ v: xs[0], label: shortDate(pts[0].date) }];
    const y = niceRange(
      pts.map((p) => p.value),
      [refLow, refHigh].filter((v): v is number => v !== null)
    );
    const outside = (v: number) => (refLow !== null && v < refLow) || (refHigh !== null && v > refHigh);
    const chart = lineChart({
      label: `${lab.name} over time`,
      height: 150,
      x,
      y: { ...y, format: (v) => fmt1(v) },
      bands: refLow !== null || refHigh !== null ? [{ from: refLow ?? y.min, to: refHigh ?? y.max, color: C.band }] : [],
      series: [
        { label: lab.name, color: C.muted, points: pts.map((p, i) => [xs[i], p.value]), width: 1.4 },
        {
          label: lab.name,
          color: C.brand,
          style: "dots",
          width: 3.4,
          points: pts.map((p, i) => [xs[i], p.value]),
          titles: pts.map((p) => `${shortDate(p.date)}: ${p.value}${lab.unit ? " " + lab.unit : ""}${outside(p.value) ? " (outside the reference range)" : ""}`)
        }
      ]
    });
    const range = refLow !== null && refHigh !== null ? `normal ${refLow}–${refHigh}` : refHigh !== null ? `normal under ${refHigh}` : refLow !== null ? `normal over ${refLow}` : "";
    return `<div><h4>${e(lab.name)}</h4>
      <p class="meta">Latest ${e(String(latest.value))}${lab.unit ? " " + e(lab.unit) : ""} · ${shortDate(latest.date)}${range ? ` · ${e(range)}` : ""}</p>${chart}</div>`;
  });
  return `<div class="labs">${cells.join("")}</div>
    <p class="caption">Shaded: the reference range the lab reported. ${data.labs.length > labs.length ? `Showing ${labs.length} of ${data.labs.length} tests; all are on <a href="/labs">Lab results</a>.` : ""}</p>`;
}

// ---------------------------------------------------------------- sleep and heart

function dailyChart(opts: {
  label: string;
  rows: { day: string; value: number }[];
  color: string;
  unit: string;
  format?: (v: number) => string;
  ref?: { y: number; label: string };
  height?: number;
  width?: number;
}): string {
  const pts: Point[] = opts.rows.map((r) => [dayMs(r.day), r.value]);
  const fmt = opts.format ?? fmt0;
  const y = niceRange(
    pts.map((p) => p[1]),
    opts.ref ? [opts.ref.y] : []
  );
  return lineChart({
    label: opts.label,
    height: opts.height ?? 200,
    width: opts.width,
    x: { min: pts[0][0] - DAY_MS, max: pts.at(-1)![0] + DAY_MS, ticks: monthTicks(pts[0][0], pts.at(-1)![0]) },
    y: { ...y, format: fmt },
    refLines: opts.ref ? [opts.ref] : [],
    series: [
      {
        label: "Each day",
        color: `color-mix(in srgb, ${opts.color} 40%, transparent)`,
        style: "dots",
        width: 2.2,
        points: pts,
        titles: opts.rows.map((r) => `${shortDate(r.day)}: ${fmt(r.value)} ${opts.unit}`)
      },
      { label: "7-day average", color: opts.color, points: rollingMean(pts, 7), gap: 4 * DAY_MS, width: 2.4 }
    ]
  });
}

function sleepTrend(data: InsightsData): string {
  const p = primaryProvider(data.sleep)!;
  const nights = windowed(data.sleep[p], 90);
  const hours = nights.map((n) => n.hours);
  const goodNights = hours.filter((h) => h >= 7).length;
  return `<div class="stats">
      ${stat(`${fmt1(mean(hours)!)} h`, "average a night")}
      ${stat(`${goodNights} of ${nights.length}`, "nights with 7+ hours")}
    </div>
    ${dailyChart({ label: "Hours of sleep per night", rows: nights.map((n) => ({ day: n.day, value: n.hours })), color: PROVIDER_COLOR[p] ?? C.brand, unit: "h", format: fmt1, ref: { y: 7, label: "7 h" } })}
    ${legend([
      { label: "Each night", color: `color-mix(in srgb, ${PROVIDER_COLOR[p] ?? C.brand} 40%, transparent)`, kind: "dot" },
      { label: "7-night average", color: PROVIDER_COLOR[p] ?? C.brand }
    ])}
    <p class="caption">Latest 90 days of ${providerName(p)} data, ${shortDate(nights[0].day)} to ${shortDate(nights.at(-1)!.day)}. Main sleep only; naps are left out.</p>`;
}

function heartTrend(data: InsightsData): string {
  const p = primaryProvider(data.heart)!;
  const rows = windowed(data.heart[p], 90);
  const color = PROVIDER_COLOR[p] ?? C.brand;
  const rhr = rows.filter((r) => r.rhr !== null).map((r) => ({ day: r.day, value: r.rhr! }));
  const hrv = rows.filter((r) => r.hrv !== null).map((r) => ({ day: r.day, value: r.hrv! }));
  const part = (title: string, help: string, list: { day: string; value: number }[], unit: string) =>
    list.length >= 7
      ? `<div><h4>${title}</h4><p class="meta">${help}</p>${dailyChart({ label: title, rows: list, color, unit, height: 200, width: 360 })}</div>`
      : "";
  return `<div class="two">
      ${part("Resting heart rate", "Lower usually means better rested.", rhr, "bpm")}
      ${part("Heart rate variability (HRV)", "Higher usually means better recovered.", hrv, "ms")}
    </div>
    <p class="caption">${providerName(p)}, latest 90 days. ${p === "oura" ? "Oura's resting heart rate is your lowest in sleep; HRV is the sleep average." : "Measured by Whoop during sleep."} Compare with your own past, not with other people.</p>`;
}

// ---------------------------------------------------------------- streaks

function streakCalendar(data: InsightsData): string {
  const sp = primaryProvider(data.sleep);
  let values: Map<string, number>;
  let goal: number;
  let what: string;
  let levels: number[];
  let fmt: (v: number) => string;
  if (data.steps.length >= 30) {
    values = new Map(data.steps.map((s) => [s.day, s.steps]));
    goal = 8000;
    levels = [3000, 6000, 8000, 10000];
    what = "days with 8,000+ steps";
    fmt = (v) => `${fmt0(v)} steps`;
  } else if (sp && data.sleep[sp].length >= 30) {
    values = new Map(data.sleep[sp].map((n) => [n.day, n.hours]));
    goal = 7;
    levels = [5, 6, 7, 8];
    what = "nights with 7+ hours of sleep";
    fmt = (v) => `${fmt1(v)} h sleep`;
  } else {
    const g = data.glucose!;
    values = new Map(g.days.filter((d) => d.n >= 50).map((d) => [d.day, (100 * d.inRange) / d.n]));
    goal = 70;
    levels = [40, 55, 70, 85];
    what = "days at 70%+ time in range";
    fmt = (v) => `${Math.round(v)}% in range`;
  }
  const days = [...values.keys()].sort();
  const end = days.at(-1)! > data.today ? days.at(-1)! : data.today;
  const s = streaks(
    days.map((d) => ({ day: d, met: values.get(d)! >= goal })),
    data.today
  );
  const last26 = days.filter((d) => dayMs(d) > dayMs(end) - 26 * 7 * DAY_MS);
  const hit = last26.filter((d) => values.get(d)! >= goal).length;
  const svg = calendar({
    label: `Calendar of ${what}`,
    end,
    weeks: 26,
    cell: (day) => {
      const v = values.get(day);
      if (v === undefined) return null;
      const level = levels.filter((l) => v >= l).length;
      return { level, title: `${shortDate(day)}: ${fmt(v)}${v >= goal ? " ✓" : ""}` };
    }
  });
  return `<div class="stats">
      ${s.current > 0 ? stat(String(s.current), "current streak") : ""}
      ${stat(String(s.longest), `longest streak${s.longestEnd ? `, ended ${shortDate(s.longestEnd)}` : ""}`)}
      ${stat(String(hit), `${what}, last 6 months`)}
    </div>${svg}
    <p class="caption">Darker means a better day; the darkest two shades meet the goal. Hover a square for the number.</p>`;
}

// ---------------------------------------------------------------- devices

function deviceCompare(data: InsightsData): string {
  const [a, b] = Object.keys(data.sleep).filter((p) => data.sleep[p].length > 0);
  const bDays = new Map(data.sleep[b].map((n) => [n.day, n.hours]));
  const both = data.sleep[a].filter((n) => bDays.has(n.day));
  const recent = windowed(both, 90);
  const diffs = recent.map((n) => n.hours - bDays.get(n.day)!);
  const avgDiff = mean(diffs)!;
  const series = [a, b].map((p) => ({
    label: providerName(p),
    color: PROVIDER_COLOR[p] ?? C.brand,
    points: rollingMean(
      recent.map((n) => [dayMs(n.day), p === a ? n.hours : bDays.get(n.day)!] as Point),
      7
    ),
    gap: 4 * DAY_MS,
    width: 2.4
  }));
  const xs = recent.map((n) => dayMs(n.day));
  const y = niceRange(series.flatMap((s) => s.points.map((p) => p[1])));
  const chart = lineChart({
    label: "Hours of sleep: two trackers on the same nights",
    height: 200,
    x: { min: xs[0] - DAY_MS, max: xs.at(-1)! + DAY_MS, ticks: monthTicks(xs[0], xs.at(-1)!) },
    y: { ...y, format: fmt1 },
    series
  });
  const more = avgDiff >= 0 ? providerName(a) : providerName(b);
  return `<div class="stats">
      ${stat(String(overlapDays(data.sleep[a], data.sleep[b])), "nights tracked by both")}
      ${stat(`${Math.round(Math.abs(avgDiff) * 60)} min`, `more sleep counted by ${more}, on average`)}
    </div>${chart}${legend(series.map((s) => ({ label: `${s.label} (7-night average)`, color: s.color })))}
    <p class="caption">Trackers estimate sleep differently, so some gap is normal. What matters is that both move the same way.</p>`;
}

// ---------------------------------------------------------------- page

// Charts that need the full width.
const WIDE = new Set<ChartId>(["lab_trends"]);

const RENDER: Record<ChartId, (d: InsightsData) => string> = {
  glucose_day: glucoseDay,
  glucose_profile: glucoseProfile,
  glucose_weeks: glucoseWeeks,
  lab_trends: labTrends,
  sleep_trend: sleepTrend,
  heart_trend: heartTrend,
  streak_calendar: streakCalendar,
  device_compare: deviceCompare
};

export function renderInsights(data: InsightsData): string {
  const { shown, locked } = chooseCharts(data);
  const wins = computeMilestones(data);

  const cards = shown.map((pick) => {
    let body: string;
    try {
      body = RENDER[pick.id](data);
    } catch (err) {
      // One chart failing must not take the page down.
      console.error(`insights: ${pick.id} failed`, err);
      body = `<p class="meta">This chart couldn't be drawn. The rest of the page is fine.</p>`;
    }
    return `<section class="card${WIDE.has(pick.id) ? " wide" : ""}" id="${pick.id}"><h2>${e(CHART_TITLES[pick.id])}</h2><p class="why">${e(pick.reason)}</p>${body}</section>`;
  });

  const lockedHtml = locked.length
    ? `<div class="locks">${locked
        .map((l) => `<div class="locked"><span class="icon">${icon("lock")}</span><div><div class="t">${e(l.title)}</div><div class="s">${e(l.unlock)}</div></div></div>`)
        .join("")}</div>`
    : "";

  if (shown.length === 0) {
    return layout(
      "Charts · AyuOS",
      `${STYLE}<div class="page-head"><div><span class="eyebrow">Charts are picked from the data you have</span><h1>Charts appear once your data does</h1>
      <p class="lede">Connect a wearable, a glucose sensor or a hospital, and the charts that fit your data show up here.</p></div>
      <a class="action" href="/">Back to Today<span class="go">→</span></a></div>${lockedHtml}`,
      "",
      "/insights"
    );
  }

  // The best milestone is the headline; the rest are chips. Good news only.
  const [top, ...rest] = wins;
  const from = data.sources.filter((src) => src !== "hospital").map((src) => (src === "labs" ? "your labs" : providerName(src)));
  const fromText = from.length > 1 ? `${from.slice(0, -1).join(", ")} and ${from.at(-1)}` : from[0] ?? "your data";
  return layout(
    "Charts · AyuOS",
    `${STYLE}<div class="page-head" style="flex-direction:column;align-items:flex-start;gap:16px">
      <div><span class="eyebrow">Picked from ${e(fromText)}</span><h1 style="max-width:900px">${top ? e(top.title) + "." : "Your charts"}</h1>${top ? `<p class="lede" style="margin:8px 0 0">${e(top.detail)}</p>` : ""}</div>
      ${rest.length ? `<div class="chips">${rest.map((w) => `<span class="milestone" title="${e(w.detail)}"><span class="tick">✓</span>${e(w.title)}</span>`).join("")}</div>` : ""}
    </div>
    <div class="charts">${cards.join("")}</div>${lockedHtml}`,
    "",
    "/insights"
  );
}

export async function insightsPage(config: PostgresConfig): Promise<string> {
  const sql = new SQL(config.connectionString);
  try {
    return renderInsights(await loadInsightsData(sql));
  } finally {
    await sql.close();
  }
}
