import { escapeHtml } from "../pages";
import { DAY_MS, dayMs, rollingMean, type Point } from "../insights/stats";
import { lineChart, monthTicks, niceRange } from "../insights/svg";
import { niceDay, nicePeriod, type PacketData } from "./bundle";
import { measureId, type ChartSpec } from "./design";
import { KIND_LABEL, urgentFindings, withUnit, type FlagKind, type MetricSummary } from "./flags";
import { RANGES } from "./ranges";
import type { Writing } from "./writer";

// The packet as one self-contained, print-ready HTML page (A4). The same HTML
// is shown in the app and turned into the PDF by html-to-pdf.swift. Light
// theme only: it's made to be printed and handed over. The charts follow the
// AI's designs (design.ts) but every point is drawn from the real series.

const e = (v: unknown) => escapeHtml(v === null || v === undefined ? "" : String(v));

const C = {
  ink: "#1d2330",
  brand: "#3c5fa8",
  second: "#c2621f",
  dots: "rgba(60, 95, 168, .35)",
  dots2: "rgba(194, 98, 31, .35)",
  band: "rgba(46, 140, 87, .10)",
  shade: "rgba(60, 95, 168, .07)"
};

const addDays = (day: string, n: number) => new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10);

function axisFormat(v: number): string {
  if (Math.abs(v) >= 1000) return `${Math.round(v / 100) / 10}k`;
  return String(Math.round(v * 10) / 10);
}

// Half-width bar chart, sized like the line charts (360 × 190).
function weeklyBars(label: string, weeks: { start: string; value: number; current: boolean }[], s: MetricSummary): string {
  const W = 360, H = 190, L = 40, R = 8, T = 10, B = 22;
  const y = niceRange(weeks.map((w) => w.value), [0]);
  const sy = (v: number) => H - B - ((v - y.min) / (y.max - y.min || 1)) * (H - B - T);
  const slot = (W - L - R) / Math.max(1, weeks.length);
  const parts: string[] = [];
  for (const t of y.ticks) {
    parts.push(`<line x1="${L}" x2="${W - R}" y1="${sy(t).toFixed(1)}" y2="${sy(t).toFixed(1)}" class="grid"/>`);
    parts.push(`<text x="${L - 5}" y="${sy(t).toFixed(1)}" class="ylab">${e(axisFormat(t))}</text>`);
  }
  let lastMonth = -1;
  weeks.forEach((w, i) => {
    const x = L + i * slot + slot * 0.15;
    const top = sy(w.value);
    parts.push(`<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${(slot * 0.7).toFixed(1)}" height="${(H - B - top).toFixed(1)}" rx="1.5" style="fill:${w.current ? C.brand : "rgba(60, 95, 168, .4)"}"><title>Week of ${e(niceDay(w.start))}: ${e(withUnit(s, w.value))}</title></rect>`);
    const month = new Date(dayMs(w.start)).getUTCMonth();
    if (month !== lastMonth) {
      lastMonth = month;
      parts.push(`<text x="${(x + slot * 0.35).toFixed(1)}" y="${H - 6}" class="xlab">${e(niceDay(w.start).split(" ")[1])}</text>`);
    }
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${e(label)}" class="chart">${parts.join("")}</svg>`;
}

function chart(d: PacketData, spec: ChartSpec): string {
  const ids = spec.measures.map(measureId);
  const sums = ids.map((id) => d.summaries.find((s) => s.id === id)!);
  const from = addDays(d.current.to, -(spec.span_days - 1));
  const x0 = dayMs(from) - DAY_MS;
  const x1 = dayMs(d.current.to) + DAY_MS;
  const curStart = dayMs(d.current.from);
  const rows = ids.map((id) => (d.series[id] ?? []).filter((r) => r.day >= from));
  const range = spec.show_normal_range && ids.length === 1 ? RANGES[ids[0]] : undefined;
  let svg: string;

  if (spec.kind === "weekly_bars") {
    // One bar per week ending on the last full day: the week's average.
    const weeks: { start: string; value: number; current: boolean }[] = [];
    for (let end = d.current.to; end >= from; end = addDays(end, -7)) {
      const start = addDays(end, -6);
      const vs = rows[0].filter((r) => r.day >= start && r.day <= end).map((r) => r.value);
      if (vs.length) weeks.unshift({ start, value: vs.reduce((a, b) => a + b, 0) / vs.length, current: start >= d.current.from });
    }
    svg = weeklyBars(spec.title, weeks, sums[0]);
  } else {
    const pts = rows.map((r) => r.map((v): Point => [dayMs(v.day), v.value]));
    const all = pts.flat().map((p) => p[1]);
    const mean = sums[0].current.mean ?? 0;
    const include = [range?.low, range?.high].filter((v): v is number => v !== null && v !== undefined && Math.abs(v - mean) < Math.max(25, Math.abs(mean) * 0.5));
    const y = niceRange(all, include);
    const colors = [[C.dots, C.brand], [C.dots2, C.second]];
    svg = lineChart({
      label: spec.title,
      height: 190,
      width: 360,
      x: { min: x0, max: x1, ticks: monthTicks(x0, x1) },
      y: { ...y, format: axisFormat },
      // The last 90 days, shaded, so "now vs before" reads at a glance.
      areas: spec.span_days > 90 ? [{ lower: [[curStart, y.min], [x1, y.min]], upper: [[curStart, y.max], [x1, y.max]], color: C.shade, opacity: 1 }] : [],
      bands: range ? [{ from: range.low ?? y.min, to: range.high ?? y.max, color: C.band }] : [],
      series: pts.flatMap((p, i) => [
        { label: `${sums[i].name}, each day`, color: colors[i][0], style: "dots" as const, width: 1.6, points: p },
        { label: `${spec.average_days}-day average`, color: colors[i][1], points: rollingMean(p, spec.average_days), gap: 4 * DAY_MS, width: 2.2 }
      ])
    });
  }

  const stat = (s: MetricSummary) =>
    `${ids.length > 1 ? `${e(s.name)}: ` : ""}<b>${s.current.mean !== null ? e(withUnit(s, s.current.mean)) : "–"}</b> last 90 days · ${
      s.previous.mean !== null ? e(withUnit(s, s.previous.mean)) : "–"
    } the 90 days before`;
  const key =
    spec.kind === "weekly_bars"
      ? `Weekly averages, last ${spec.span_days} days; darker bars are the last 90 days.`
      : `Last ${spec.span_days} days: dots each day, line ${spec.average_days}-day average${ids.length > 1 ? ` (${e(sums[0].name)} blue, ${e(sums[1].name)} orange)` : ""}${range ? `, green band normal range ${e(range.label)}` : ""}${spec.span_days > 90 ? ", shaded the last 90 days" : ""}.`;
  return `<div class="chart-box">
    <h4>${e(spec.title)}</h4>
    <div class="chart-stat">${sums.map(stat).join("<br>")}</div>
    ${svg}
    <p class="caption">${e(spec.caption)}</p>
    <p class="caption key">${key}</p>
  </div>`;
}

const kindClass: Record<FlagKind, string> = { urgent: "t-urg", out_of_range: "t-out", low_nights: "t-out", changed: "t-chg" };

export interface RenderInput {
  data: PacketData;
  writing: Writing;
  name: string;
  createdAt: Date;
}

export function renderPacket({ data: d, writing: w, name, createdAt }: RenderInput): string {
  const doc = d.doctor;
  const t = w.text;
  const prepared = niceDay(createdAt.toISOString().slice(0, 10));
  const who = [name ? `<b>${e(name)}</b>` : "", d.profile.age !== null ? `${d.profile.age} years` : "", d.profile.sex ?? ""].filter(Boolean).join(" · ");
  const urgent = urgentFindings(d.flags);
  const findings = t.key_findings.map((k) => `<li>${e(k.text)}</li>`).join("");
  const questions = t.questions.map((q) => `<li>${e(q.text)}</li>`).join("");
  const note = (id: string) => t.flag_notes.find((n) => n.id === id)?.text ?? "";

  const flagRows = d.flags.length
    ? `<table class="flags"><tr><th style="width:15%">Flag</th><th style="width:20%">Measure</th><th style="width:30%">Numbers</th><th>What it means for this visit</th></tr>${d.flags
        .map((f) => `<tr><td>${f.kinds.map((k) => `<span class="tag ${kindClass[k]}">${KIND_LABEL[k]}</span>`).join("")}</td><td>${e(f.test)}</td><td>${e(f.text)}</td><td>${e(note(f.id))}</td></tr>`)
        .join("")}</table>`
    : `<p class="muted">No flags in the last 90 days.</p>`;

  const tableIds = [...new Set([...t.summary_measures.map(measureId), ...d.flags.map((f) => f.metric)])];
  const summaryRows = tableIds
    .map((id) => d.summaries.find((s) => s.id === id))
    .filter((s): s is MetricSummary => !!s)
    .map((s) => {
      const r = RANGES[s.id];
      const flagged = d.flags.some((f) => f.metric === s.id);
      return `<tr${flagged ? ' class="flagged"' : ""}><td>${e(s.name)}</td>
        <td class="num">${s.current.mean !== null ? e(withUnit(s, s.current.mean)) : "–"}</td>
        <td class="num">${s.previous.mean !== null ? e(withUnit(s, s.previous.mean)) : "–"}</td>
        <td class="num">${s.current.min !== null && s.current.max !== null ? `${e(withUnit(s, s.current.min))} – ${e(withUnit(s, s.current.max))}` : "–"}</td>
        <td>${r ? e(r.label) : '<span class="muted">trend only</span>'}</td>
        <td class="num">${s.current.days} / 90</td></tr>`;
    })
    .join("");
  const sourceLine = d.sources.map((s) => `${s.name}${s.lastSync ? `, synced ${niceDay(s.lastSync.slice(0, 10))}` : ""}`).join("<br>");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Doctor packet · ${e(doc.visit)} · ${e(prepared)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font: 9.6pt/1.42 -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; color: ${C.ink}; margin: 0; background: #fff; }
  .page { max-width: 760px; margin: 0 auto; padding: 18px 8px; }
  header { border-bottom: 2px solid ${C.brand}; padding-bottom: 7px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
  header h1 { font-size: 16pt; margin: 0; color: ${C.brand}; letter-spacing: -0.2px; }
  header .who { margin-top: 2px; }
  header .meta { text-align: right; font-size: 8pt; color: #555; line-height: 1.45; }
  h2 { font-size: 11pt; color: ${C.brand}; margin: 13px 0 5px; padding-bottom: 2px; border-bottom: 1px solid #d5dee8; break-after: avoid; page-break-after: avoid; }
  h4 { margin: 0 0 2px; font-size: 9.5pt; }
  ul, ol { margin: 4px 0; padding-left: 18px; } li { margin: 2px 0; }
  .reason { background: #f4f7fa; border-left: 3px solid ${C.brand}; padding: 5px 10px; font-style: italic; }
  .note { font-size: 7.8pt; color: #6b7380; margin: 2px 0 0; }
  table { width: 100%; border-collapse: collapse; font-size: 8.6pt; margin: 3px 0 6px; }
  th { text-align: left; background: #eef2f6; font-weight: 600; padding: 4px 6px; border-bottom: 1px solid #c9d3de; }
  td { padding: 3.5px 6px; border-bottom: 1px solid #e6eaef; vertical-align: top; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  td.num { white-space: nowrap; }
  tr.flagged td:first-child { font-weight: 600; }
  .tag { display: inline-block; font-size: 7.3pt; font-weight: 600; padding: 1px 5px; border-radius: 3px; margin: 0 3px 2px 0; white-space: nowrap; }
  .t-urg { background: #b3261e; color: #fff; } .t-out { background: #ffe9d6; color: #8a4600; } .t-chg { background: #fde2e0; color: #8f1d16; }
  .charts { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; }
  .chart-box { break-inside: avoid; page-break-inside: avoid; }
  .chart-stat { font-size: 8pt; color: #444; margin-bottom: 2px; }
  .chart { width: 100%; height: auto; display: block; overflow: visible; }
  .chart text { font-size: 10px; fill: #6b7380; }
  .chart .ylab { text-anchor: end; dominant-baseline: middle; }
  .chart .xlab { text-anchor: middle; }
  .chart .reflab { text-anchor: start; dominant-baseline: middle; font-size: 9px; }
  .chart .grid { stroke: #e6eaef; stroke-width: 1; }
  .chart .axis { stroke: #9aa3ad; }
  .chart .ref { stroke: #9aa3ad; stroke-dasharray: 3 3; stroke-width: 1; }
  .caption { font-size: 7.8pt; color: #3d4450; margin: 2px 0 0; }
  .caption.key { font-size: 7.2pt; color: #7a828d; }
  .legend-line { font-size: 7.8pt; color: #555; margin: 0 0 6px; }
  .sw { display: inline-block; width: 14px; height: 8px; vertical-align: middle; margin: 0 4px 0 8px; border-radius: 2px; }
  .box { border: 1px solid #d5dee8; border-radius: 4px; padding: 6px 10px; break-inside: avoid; page-break-inside: avoid; }
  .ok { color: #2e6b34; font-weight: 600; } .bad { color: #b3261e; font-weight: 600; }
  .disclaimer { background: #f6f6f6; border-radius: 4px; padding: 7px 10px; font-size: 8.4pt; break-inside: avoid; page-break-inside: avoid; }
  .muted { color: #6b7380; } .small { font-size: 8pt; }
  .new-page { break-before: page; page-break-before: always; }
  footer { margin-top: 10px; font-size: 7.6pt; color: #888; display: flex; justify-content: space-between; }
</style></head><body><div class="page">

<header>
  <div>
    <h1>Doctor packet: ${e(doc.visit)}</h1>
    <div class="who">${who || '<span class="muted">Name, age and sex not recorded</span>'}</div>
  </div>
  <div class="meta">
    Prepared ${e(prepared)} by AyuOS<br>
    ${e(sourceLine).replace(/&lt;br&gt;/g, "<br>")}<br>
    Last 90 days: ${e(nicePeriod(d.current))}<br>
    Compared with: ${e(nicePeriod(d.previous))}
  </div>
</header>

<h2>Reason for visit</h2>
<div class="reason">${d.reason ? `“${e(d.reason)}”` : '<span class="muted">Not given.</span>'}</div>

<h2>Key findings</h2>
<ul>${findings}</ul>
<p class="note">Measures, charts and text chosen and written by AI (${e(w.model)}) from the numbers in this packet; every number was checked against the data (${w.check.numbersChecked} numbers).</p>

<h2>Flags needing attention</h2>
${flagRows}
<p class="note">Flags computed by code from the last 90 days against AyuOS's standard ranges and change thresholds (draft, pending clinical review).</p>

<h2>Questions to ask</h2>
<ol>${questions}</ol>

<h2 class="new-page">Charts</h2>
<div class="charts">${t.charts.map((c) => chart(d, c)).join("")}</div>

<h2>Summary: last 90 days</h2>
<table>
  <tr><th style="width:30%">Measure</th><th>Last 90 days</th><th>90 days before</th><th>Daily low – high</th><th style="width:13%">Range</th><th style="width:9%">Days</th></tr>
  ${summaryRows}
  ${d.singles.map((s) => `<tr><td>${e(s.name)}</td><td class="num" colspan="5">${e(s.value)} on ${e(niceDay(s.day))} (single reading)</td></tr>`).join("")}
</table>
<p class="note">All values from consumer devices (${e(d.sources.map((x) => x.name).join(", "))}): estimates, not clinical measurements.</p>

<h2>Not in this packet</h2>
<p class="small">Hospital records aren't connected yet, so this packet has no: ${e(doc.notYetIncluded.join("; "))}.</p>

<h2>Urgent warning signs</h2>
<div class="box">
  <div><b>From the data:</b> ${urgent.length ? `<span class="bad">${urgent.map(e).join("; ")}</span>` : '<span class="ok">None found.</span>'}</div>
  <div style="margin-top:4px"><b>Seek emergency care (call your local emergency number) if you have:</b></div>
  <ul class="small">${doc.emergency.map((x) => `<li>${e(x)}</li>`).join("")}</ul>
  <p class="note">Draft list, pending review by the team's doctor.</p>
</div>

<h2>Discuss this with your doctor</h2>
<div class="disclaimer">This packet was prepared by AyuOS from your own data. It is a summary to help your visit, not a diagnosis or treatment advice. Results may be incomplete or out of date, and your doctor may have information that is not here. Don't start, stop or change any medicine based on this packet.</div>

<footer><span>Prepared by AyuOS on ${e(prepared)} · Not a diagnosis</span><span>${e(doc.visit)}</span></footer>
</div></body></html>`;
}
