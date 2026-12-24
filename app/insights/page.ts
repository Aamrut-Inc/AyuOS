import { SQL } from "bun";
import type { PostgresConfig } from "../../load/config";
import { escapeHtml, icon, layout } from "../pages";
import { CHART_TITLES, chooseCharts, overlapDays, primaryProvider, providerName, type ChartId } from "./choose";
import { loadInsightsData, type InsightsData } from "./data";
import { computeMilestones } from "./milestones";
import { DAY_MS, baselineDeviations, dailyProfile, dayMs, dayStr, glucoseEpisodes, gmi, mean, rollingMean, streaks, timeInRanges, type GlucoseEpisode, type Point } from "./stats";
import { TIP_SCRIPT, calendar, episodeMap, hourLabel, legend, lineChart, monthTicks, niceRange, niceTicks, shortDate } from "./svg";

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
  .chart .track { stroke: var(--line); stroke-width: 6; stroke-linecap: round; }
  .chart .track.none { stroke-width: 1; stroke-dasharray: 2 4; }
  .episodes { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; font-variant-numeric: tabular-nums; }
  .episodes th { text-align: left; font-weight: 500; color: var(--muted); font-size: 12px; padding: 4px 8px 4px 0; border-bottom: 1px solid var(--line); }
  .episodes td { padding: 5px 8px 5px 0; border-bottom: 1px solid var(--line); }
  .episodes .sw { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
  .chart .hov { fill: transparent; }
  .chart rect[data-tip]:not(.hov):hover, .chart circle[data-tip]:hover { stroke: var(--ink); stroke-width: 1.5; }
  .chart .ring { fill: var(--card); stroke: var(--ink); stroke-width: 2; pointer-events: none; }
  .tip { position: fixed; z-index: 50; pointer-events: none; opacity: 0; transition: opacity .08s; background: var(--ink); color: var(--card);
    border-radius: 8px; padding: 6px 9px; font-size: 12px; line-height: 1.35; white-space: nowrap; box-shadow: 0 4px 14px rgba(0,0,0,.18); }
  .tip.on { opacity: 1; }
  .tip b { display: block; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tip span { opacity: .75; }
  .calkey { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--muted); margin-top: 10px; }
  .calkey span { display: inline-flex; align-items: center; gap: 5px; }
  .calkey svg { width: 12px; height: 12px; display: inline-block; }
  .two .stats { margin: 4px 0 6px; }
  .two .stat .v { font-size: 22px; }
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

const mgdl = (v: number) => `${fmt0(v)} mg/dL`;
const when = (t: number) => `${shortDate(isoDay(t))}, ${clock(t)}`;

function glucoseDay(data: InsightsData): string {
  const g = data.glucose!;
  const start = g.lastT - DAY_MS;
  const readings = g.readings.filter((r) => r.t > start);
  const values = readings.map((r) => r.v);
  const latest = readings.at(-1)!;
  const ticks = [];
  for (let t = Math.ceil(start / (3 * 3_600_000)) * 3 * 3_600_000; t <= g.lastT; t += 3 * 3_600_000) {
    ticks.push({ v: t, label: hourLabel(new Date(t).getUTCHours()) });
  }
  const events = g.events.filter((ev) => ev.t > start && ev.kind !== "blood_glucose");
  const fingersticks = g.events.filter((ev) => ev.t > start && ev.kind === "blood_glucose");
  const tir = timeInRanges(values);
  const chart = lineChart({
    label: "Glucose over the last 24 hours",
    height: 240,
    x: { min: start, max: g.lastT, ticks },
    y: { min: 40, max: Math.max(265, Math.max(...values) + 15), ticks: [70, 180, 250] },
    bands: [{ from: 70, to: 180, color: C.band }],
    series: [
      { label: "Glucose", color: C.brand, points: readings.map((r) => [r.t, r.v] as Point), gap: 20 * 60_000, width: 2.2 },
      {
        label: "Fingerstick",
        color: C.fingerstick,
        style: "dots",
        width: 4,
        points: fingersticks.map((f) => [f.t, f.value] as Point),
        tips: fingersticks.map((f) => ({ v: `Fingerstick ${mgdl(f.value)}`, d: when(f.t) }))
      }
    ],
    hover: readings.map((r) => ({ x: r.t, ys: [r.v], tip: { v: mgdl(r.v), d: when(r.t) } })),
    markers: events.map((ev) => ({
      x: ev.t,
      color: ev.kind === "insulin_dose" ? C.insulin : C.carbs,
      tip: { v: `${ev.kind === "insulin_dose" ? "Insulin" : "Carbs"} ${fmt1(ev.value)} ${ev.unit}`, d: when(ev.t) }
    }))
  });
  const legendItems: Parameters<typeof legend>[0] = [{ label: "Target 70–180", color: C.band, kind: "box" }];
  if (events.some((ev) => ev.kind === "insulin_dose")) legendItems.push({ label: "Insulin", color: C.insulin, kind: "box" });
  if (events.some((ev) => ev.kind === "carbs_intake")) legendItems.push({ label: "Carbs", color: C.carbs, kind: "box" });
  if (fingersticks.length) legendItems.push({ label: "Fingerstick", color: C.fingerstick, kind: "dot" });
  return `<div class="stats">
      ${stat(`${fmt0(latest.v)} <small>mg/dL</small>`, `latest, ${clock(latest.t)}`)}
      ${stat(pct(tir.low + tir.veryLow), "below 70")}
      ${stat(pct(tir.high + tir.veryHigh), "above 180")}
    </div>${chart}${legend(legendItems)}`;
}

function glucoseProfile(data: InsightsData): string {
  const g = data.glucose!;
  const values = g.readings.map((r) => r.v);
  const avg = mean(values)!;
  const sd = Math.sqrt(mean(values.map((v) => (v - avg) ** 2))!);
  const tir = timeInRanges(values);
  const profile = dailyProfile(g.readings);
  const first = isoDay(g.readings[0].t);
  const at = (k: "p5" | "p25" | "p50" | "p75" | "p95") => profile.map((p) => [p.hour, p[k]] as Point);
  const hm = (hour: number) => {
    const h = Math.floor(hour);
    const m = Math.round((hour - h) * 60);
    return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 || h === 24 ? "am" : "pm"}`;
  };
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
    series: [{ label: "Median", color: C.brand, points: at("p50"), width: 2.4 }],
    hover: profile.map((p) => ({ x: p.hour, ys: [p.p50], tip: { v: `Usually ${fmt0(p.p50)} mg/dL`, d: `around ${hm(p.hour)} · range ${fmt0(p.p5)}–${fmt0(p.p95)}` } }))
  });
  return `<div class="stats">
      ${stat(pct(tir.low + tir.veryLow), "below 70 · goal <4%")}
      ${stat(pct(tir.high + tir.veryHigh), "above 180 · goal <25%")}
      ${stat(`${fmt1(gmi(avg))}%`, "estimated A1c")}
      ${stat(`${Math.round((100 * sd) / avg)}%`, "variability · goal <36%")}
    </div>${chart}
    ${legend([
      { label: "Median", color: C.brand },
      { label: "Middle 50%", color: "color-mix(in srgb, var(--brand) 35%, transparent)", kind: "box" },
      { label: "Middle 90%", color: "color-mix(in srgb, var(--brand) 15%, transparent)", kind: "box" }
    ])}
    <p class="caption">${shortDate(first)} – ${shortDate(isoDay(g.lastT))}. Estimated A1c is from CGM, not a lab test.</p>`;
}

function glucoseWeeks(data: InsightsData): string {
  const g = data.glucose!;
  const weeks = g.weeks.filter((w) => w.days >= 4);
  const xs = weeks.map((w) => dayMs(w.week));
  const low = weeks.map((w, i) => [xs[i], (100 * w.low) / w.n] as Point);
  const high = weeks.map((w, i) => [xs[i], (100 * w.high) / w.n] as Point);
  const top = Math.max(30, ...high.map((p) => p[1]), ...low.map((p) => p[1])) * 1.08;
  const step = Math.ceil(weeks.length / 8);
  const chart = lineChart({
    label: "Share of time below 70 and above 180, per week",
    height: 220,
    x: {
      min: xs[0] - 3 * DAY_MS,
      max: xs.at(-1)! + 3 * DAY_MS,
      ticks: weeks.filter((_, i) => i % step === 0).map((w) => {
        const d = new Date(`${w.week}T00:00:00Z`);
        return { v: dayMs(w.week), label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}` };
      })
    },
    y: { min: 0, max: top, ticks: niceTicks(0, top, 4).filter((t) => t <= top), format: (v) => `${v}%` },
    refLines: [
      { y: 4, label: "4%" },
      { y: 25, label: "25%" }
    ],
    series: [
      { label: "Above 180", color: C.veryHigh, points: high, width: 2.4, gap: 8 * DAY_MS },
      { label: "Below 70", color: C.low, points: low, width: 2.4, gap: 8 * DAY_MS },
      { label: "Above 180", color: C.veryHigh, style: "dots", width: 3, points: high },
      { label: "Below 70", color: C.low, style: "dots", width: 3, points: low }
    ],
    hover: weeks.map((w, i) => ({
      x: xs[i],
      ys: [low[i][1], high[i][1]],
      tip: { v: `Below 70: ${fmt1(low[i][1])}% · Above 180: ${fmt1(high[i][1])}%`, d: `Week of ${shortDate(w.week)}` }
    }))
  });
  const last = weeks.at(-1)!;
  return `<div class="stats">
      ${stat(pct(last.low / last.n), "below 70, this week")}
      ${stat(pct(last.high / last.n), "above 180, this week")}
    </div>${chart}${legend([
      { label: "Above 180 · goal <25%", color: C.veryHigh },
      { label: "Below 70 · goal <4%", color: C.low }
    ])}`;
}

function glucoseEpisodesChart(data: InsightsData): string {
  const g = data.glucose!;
  const episodes = glucoseEpisodes(g.readings);
  const covered = new Set(g.readings.map((r) => isoDay(r.t)));
  const lastDay = isoDay(g.lastT);
  const firstDay = [...covered].sort()[0];
  const nDays = Math.min(14, Math.round((dayMs(lastDay) - dayMs(firstDay)) / DAY_MS) + 1);
  const days = Array.from({ length: nDays }, (_, i) => dayStr(dayMs(lastDay) - (nDays - 1 - i) * DAY_MS));
  const lows = episodes.filter((ep) => ep.kind === "low");
  const highs = episodes.filter((ep) => ep.kind === "high");
  const color = (ep: GlucoseEpisode) => (ep.kind === "low" ? (ep.severe ? C.veryLow : C.low) : ep.severe ? C.veryHigh : C.high);
  const dur = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`);
  const map = episodeMap({
    label: "Spells of low and high glucose by day and time of day",
    days,
    covered,
    width: 1100,
    spans: episodes.map((ep) => ({
      start: ep.start,
      end: ep.end,
      color: color(ep),
      tip: { v: `${ep.kind === "low" ? "Low, down to" : "High, up to"} ${mgdl(ep.extreme)}`, d: `${shortDate(isoDay(ep.start))}, ${clock(ep.start)}–${clock(ep.end)} · ${dur(ep.minutes)}` }
    }))
  });

  // The 3-hour block most lows (else highs) start in, if one stands out.
  const commonBlock = (list: GlucoseEpisode[]) => {
    if (list.length < 3) return null;
    const counts = new Map<number, number>();
    for (const ep of list) {
      const b = Math.floor(new Date(ep.start).getUTCHours() / 3);
      counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    const [block, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return n >= 2 && n / list.length >= 0.4 ? `${hourLabel(block * 3)}–${hourLabel(block * 3 + 3)}` : null;
  };
  const lowBlock = commonBlock(lows);
  const highBlock = commonBlock(highs);
  const total = (list: GlucoseEpisode[]) => list.reduce((a, ep) => a + ep.minutes, 0);

  const recent = [...episodes].sort((a, b) => b.start - a.start).slice(0, 5);
  const table = recent.length
    ? `<table class="episodes"><thead><tr><th></th><th>When</th><th>Lasted</th><th>Lowest / highest</th></tr></thead><tbody>${recent
        .map(
          (ep) =>
            `<tr><td><span class="sw" style="background:${color(ep)}"></span>${ep.kind === "low" ? "Low" : "High"}</td><td>${when(ep.start)}</td><td>${dur(ep.minutes)}</td><td>${mgdl(ep.extreme)}</td></tr>`
        )
        .join("")}</tbody></table>`
    : `<p class="meta" style="margin-top:12px">No spells out of range in these ${nDays} days.</p>`;

  return `<div class="stats">
      ${stat(String(lows.length), lows.length ? `lows · ${dur(total(lows))}` : "lows")}
      ${stat(String(highs.length), highs.length ? `highs · ${dur(total(highs))}` : "highs")}
      ${lowBlock ? stat(lowBlock, "most lows start") : highBlock ? stat(highBlock, "most highs start") : ""}
    </div>${map}${legend([
      { label: "Low", color: C.low, kind: "box" },
      { label: "Below 54", color: C.veryLow, kind: "box" },
      { label: "High", color: C.high, kind: "box" },
      { label: "Above 250", color: C.veryHigh, kind: "box" }
    ])}${table}
    <p class="caption">A spell is 15+ minutes outside 70–180 mg/dL.</p>`;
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
    const unit = lab.unit ? ` ${lab.unit}` : "";
    const chart = lineChart({
      label: `${lab.name} over time`,
      height: 150,
      x,
      y: { ...y, format: (v) => fmt1(v) },
      bands: refLow !== null || refHigh !== null ? [{ from: refLow ?? y.min, to: refHigh ?? y.max, color: C.band }] : [],
      series: [
        { label: lab.name, color: C.muted, points: pts.map((p, i) => [xs[i], p.value]), width: 1.4 },
        { label: lab.name, color: C.brand, style: "dots", width: 3.4, points: pts.map((p, i) => [xs[i], p.value]) }
      ],
      hover: pts.map((p, i) => ({ x: xs[i], ys: [p.value], tip: { v: `${p.value}${unit}${outside(p.value) ? " · outside normal" : ""}`, d: shortDate(p.date) } }))
    });
    const range = refLow !== null && refHigh !== null ? `normal ${refLow}–${refHigh}` : refHigh !== null ? `normal under ${refHigh}` : refLow !== null ? `normal over ${refLow}` : "";
    return `<div><h4>${e(lab.name)}</h4>
      <p class="meta">${e(String(latest.value))}${e(unit)}${range ? ` · ${e(range)}` : ""}</p>${chart}</div>`;
  });
  return `<div class="labs">${cells.join("")}</div>
    <p class="caption">Shaded: normal range. ${data.labs.length > labs.length ? `<a href="/labs">All ${data.labs.length} tests</a>` : ""}</p>`;
}

// ---------------------------------------------------------------- sleep and heart

function sleepTrend(data: InsightsData): string {
  const p = primaryProvider(data.sleep)!;
  const nights = windowed(data.sleep[p], 90);
  const hours = nights.map((n) => n.hours);
  const color = PROVIDER_COLOR[p] ?? C.brand;
  const pts: Point[] = nights.map((n) => [dayMs(n.day), n.hours]);
  const avg = new Map(rollingMean(pts, 7).map(([x, y]) => [x, y]));
  const y = niceRange(hours, [7]);
  const chart = lineChart({
    label: "Hours of sleep per night",
    height: 200,
    x: { min: pts[0][0] - DAY_MS, max: pts.at(-1)![0] + DAY_MS, ticks: monthTicks(pts[0][0], pts.at(-1)![0]) },
    y: { ...y, format: fmt1 },
    refLines: [{ y: 7, label: "7 h" }],
    series: [
      { label: "Each night", color: `color-mix(in srgb, ${color} 40%, transparent)`, style: "dots", width: 2.2, points: pts },
      { label: "7-night average", color, points: rollingMean(pts, 7), gap: 4 * DAY_MS, width: 2.4 }
    ],
    hover: nights.map((n, i) => {
      const a = avg.get(pts[i][0]);
      return { x: pts[i][0], ys: [n.hours], tip: { v: `${fmt1(n.hours)} h`, d: `${shortDate(n.day)}${a !== undefined ? ` · week avg ${fmt1(a)} h` : ""}` } };
    })
  });
  return `<div class="stats">
      ${stat(`${fmt1(mean(hours)!)} h`, "average")}
      ${stat(`${hours.filter((h) => h >= 7).length}/${nights.length}`, "nights with 7+ h")}
    </div>${chart}${legend([
      { label: "Each night", color: `color-mix(in srgb, ${color} 40%, transparent)`, kind: "dot" },
      { label: "7-night average", color }
    ])}`;
}

// A day against the person's own previous four weeks. Doctors read heart
// rate and HRV this way: the absolute number varies a lot between people,
// a change from your usual is what carries information.

// How far from the usual counts as unusual, in standard deviations. At 1 a
// third of ordinary days would be flagged; 1.5 flags about one in eight.
const SWING = 1.5;

function deviationChart(opts: { title: string; rows: { day: string; value: number }[]; from: number; unit: string; color: string }): string {
  const devs = baselineDeviations(opts.rows).filter((d) => dayMs(d.day) > opts.from);
  if (devs.length < 7) return "";
  const xs = devs.map((d) => dayMs(d.day));
  const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${fmt0(Math.abs(v))}`;
  const outside = (d: (typeof devs)[number]) => Math.abs(d.diff) > SWING * d.sd;
  const extent = Math.max(...devs.map((d) => Math.max(Math.abs(d.diff), SWING * d.sd))) * 1.1;
  const ticks = niceTicks(-extent, extent, 4);
  const chart = lineChart({
    label: `${opts.title}: difference from your usual, per day`,
    height: 200,
    width: 520,
    x: { min: xs[0] - DAY_MS, max: xs.at(-1)! + DAY_MS, ticks: monthTicks(xs[0], xs.at(-1)!) },
    y: { min: Math.min(-extent, ticks[0]), max: Math.max(extent, ticks.at(-1)!), ticks, format: (v) => (v === 0 ? "usual" : signed(v)) },
    areas: [{ lower: devs.map((d, i) => [xs[i], -SWING * d.sd] as Point), upper: devs.map((d, i) => [xs[i], SWING * d.sd] as Point), color: opts.color, opacity: 0.14 }],
    refLines: [{ y: 0, label: "" }],
    series: [
      { label: "Difference", color: `color-mix(in srgb, ${opts.color} 45%, transparent)`, points: devs.map((d, i) => [xs[i], d.diff] as Point), width: 1.3, gap: 3 * DAY_MS },
      { label: "Usual day", color: `color-mix(in srgb, ${opts.color} 55%, transparent)`, style: "dots", width: 2, points: devs.filter((d) => !outside(d)).map((d) => [dayMs(d.day), d.diff] as Point) },
      { label: "Unusual day", color: "var(--bad)", style: "dots", width: 3.2, points: devs.filter(outside).map((d) => [dayMs(d.day), d.diff] as Point) }
    ],
    hover: devs.map((d, i) => ({
      x: xs[i],
      ys: [d.diff],
      tip: { v: `${fmt0(d.value)} ${opts.unit} (${signed(d.diff)})`, d: `${shortDate(d.day)} · usual ${fmt0(d.baseline)}` }
    }))
  });
  const last = devs.at(-1)!;
  return `<div><h4>${opts.title}</h4>
    <div class="stats">${stat(`${signed(last.diff)} <small>${opts.unit}</small>`, `latest vs usual (${fmt0(last.baseline)})`)}</div>
    ${chart}</div>`;
}

function heartTrend(data: InsightsData): string {
  const p = primaryProvider(data.heart)!;
  // 90 days shown, plus four weeks before them to set the first baselines.
  const rows = windowed(data.heart[p], 90 + 28);
  const color = PROVIDER_COLOR[p] ?? C.brand;
  const from = dayMs(rows.at(-1)!.day) - 90 * DAY_MS;
  const rhr = rows.filter((r) => r.rhr !== null).map((r) => ({ day: r.day, value: r.rhr! }));
  const hrv = rows.filter((r) => r.hrv !== null).map((r) => ({ day: r.day, value: r.hrv! }));
  return `<div class="two">
      ${deviationChart({ title: "Resting heart rate", rows: rhr, from, unit: "bpm", color })}
      ${deviationChart({ title: "HRV", rows: hrv, from, unit: "ms", color })}
    </div>
    ${legend([
      { label: "Your normal range", color: `color-mix(in srgb, ${color} 25%, transparent)`, kind: "box" },
      { label: "Unusual day", color: "var(--bad)", kind: "dot" }
    ])}
    <p class="caption">Usual = your average over the 4 weeks before each day.</p>`;
}

// ---------------------------------------------------------------- streaks

function streakCalendar(data: InsightsData): string {
  const sp = primaryProvider(data.sleep);
  let values: Map<string, number>;
  let goal: number;
  let what: string;
  let levels: number[];
  let fmt: (v: number) => string;
  let short: (v: number) => string;
  if (data.steps.length >= 30) {
    values = new Map(data.steps.map((s) => [s.day, s.steps]));
    goal = 8000;
    levels = [3000, 6000, 8000, 10000];
    what = "days with 8,000+ steps";
    fmt = (v) => `${fmt0(v)} steps`;
    short = (v) => `${v / 1000}k`;
  } else if (sp && data.sleep[sp].length >= 30) {
    values = new Map(data.sleep[sp].map((n) => [n.day, n.hours]));
    goal = 7;
    levels = [5, 6, 7, 8];
    what = "nights with 7+ h sleep";
    fmt = (v) => `${fmt1(v)} h sleep`;
    short = (v) => `${v} h`;
  } else {
    const g = data.glucose!;
    values = new Map(g.days.filter((d) => d.n >= 50).map((d) => [d.day, (100 * d.inRange) / d.n]));
    goal = 70;
    levels = [40, 55, 70, 85];
    what = "days 70%+ in range";
    fmt = (v) => `${Math.round(v)}% in range`;
    short = (v) => `${v}%`;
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
      return { level: levels.filter((l) => v >= l).length, tip: { v: `${fmt(v)}${v >= goal ? " ✓" : ""}`, d: shortDate(day) } };
    }
  });
  // Key: what each shade means, the goal shades ticked.
  const keyItems = [
    { cls: "lvl0", label: `under ${short(levels[0])}` },
    ...levels.map((l, i) => ({ cls: `lvl${i + 1}`, label: `${short(l)}+${l >= goal ? " ✓" : ""}` })),
    { cls: "lvl-none", label: "no data" }
  ];
  const key = `<div class="calkey">${keyItems
    .map((k) => `<span><svg width="12" height="12" class="chart"><rect width="12" height="12" rx="2.5" class="${k.cls}"/></svg>${e(k.label)}</span>`)
    .join("")}</div>`;
  return `<div class="stats">
      ${s.current > 0 ? stat(String(s.current), "current streak") : ""}
      ${stat(String(s.longest), "longest streak")}
      ${stat(String(hit), `${what}, 6 months`)}
    </div>${svg}${key}`;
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
  const avgA = new Map(series[0].points);
  const avgB = new Map(series[1].points);
  const chart = lineChart({
    label: "Hours of sleep: two trackers on the same nights",
    height: 200,
    x: { min: xs[0] - DAY_MS, max: xs.at(-1)! + DAY_MS, ticks: monthTicks(xs[0], xs.at(-1)!) },
    y: { ...y, format: fmt1 },
    series,
    hover: recent.flatMap((n, i) => {
      const ya = avgA.get(xs[i]);
      const yb = avgB.get(xs[i]);
      if (ya === undefined || yb === undefined) return [];
      return [{ x: xs[i], ys: [ya, yb], tip: { v: `${providerName(a)} ${fmt1(n.hours)} h · ${providerName(b)} ${fmt1(bDays.get(n.day)!)} h`, d: shortDate(n.day) } }];
    })
  });
  const more = avgDiff >= 0 ? providerName(a) : providerName(b);
  return `<div class="stats">
      ${stat(String(overlapDays(data.sleep[a], data.sleep[b])), "nights tracked by both")}
      ${stat(`${Math.round(Math.abs(avgDiff) * 60)} min`, `more sleep counted by ${more}`)}
    </div>${chart}${legend(series.map((s) => ({ label: `${s.label}, 7-night avg`, color: s.color })))}`;
}

// ---------------------------------------------------------------- page

// Charts that need the full width.
const WIDE = new Set<ChartId>(["lab_trends", "glucose_episodes", "heart_trend"]);

const RENDER: Record<ChartId, (d: InsightsData) => string> = {
  glucose_day: glucoseDay,
  glucose_episodes: glucoseEpisodesChart,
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
      TIP_SCRIPT,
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
    TIP_SCRIPT,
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
