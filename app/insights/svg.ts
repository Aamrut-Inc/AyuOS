import { escapeHtml } from "../pages";
import { DAY_MS, type Point } from "./stats";

// Small chart drawing kit. Everything is server-rendered SVG: no chart
// library, nothing fetched from the internet, and colors are CSS variables
// (style="stroke:var(--x)") so dark mode follows the rest of the app.

const DEFAULT_W = 640;
const W = DEFAULT_W;
const PAD = { top: 12, right: 40, bottom: 26, left: 44 };

export interface Tick {
  v: number;
  label: string;
}

export interface Series {
  label: string;
  color: string;
  points: Point[];
  style?: "line" | "dots";
  width?: number;
  dashed?: boolean;
  // Break the line where consecutive points are further apart than this.
  gap?: number;
  // Hover text per point (dots only).
  titles?: string[];
}

export interface LineChartSpec {
  label: string;
  height?: number;
  // Narrower for charts shown side by side, so text keeps its size.
  width?: number;
  x: { min: number; max: number; ticks: Tick[] };
  y: { min: number; max: number; ticks: number[]; format?: (v: number) => string };
  // Horizontal shaded stripes, e.g. a lab's normal range.
  bands?: { from: number; to: number; color: string }[];
  // Filled areas between two lines, e.g. glucose percentiles.
  areas?: { lower: Point[]; upper: Point[]; color: string; opacity: number }[];
  refLines?: { y: number; label: string }[];
  series: Series[];
  // Events drawn as ticks along the bottom (insulin, carbs).
  markers?: { x: number; color: string; title: string }[];
}

const e = escapeHtml;
const f = (n: number) => (Math.round(n * 10) / 10).toString();

function scale(d0: number, d1: number, r0: number, r1: number) {
  const span = d1 - d0 || 1;
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

function path(points: Point[], sx: (v: number) => number, sy: (v: number) => number, gap?: number): string {
  let d = "";
  points.forEach(([x, y], i) => {
    const broken = i === 0 || (gap !== undefined && x - points[i - 1][0] > gap);
    d += `${broken ? "M" : "L"}${f(sx(x))},${f(sy(y))}`;
  });
  return d;
}

export function lineChart(spec: LineChartSpec): string {
  const H = spec.height ?? 220;
  const W = spec.width ?? DEFAULT_W;
  const sx = scale(spec.x.min, spec.x.max, PAD.left, W - PAD.right);
  const sy = scale(spec.y.min, spec.y.max, H - PAD.bottom, PAD.top);
  const clampY = (v: number) => Math.min(spec.y.max, Math.max(spec.y.min, v));
  const fmt = spec.y.format ?? ((v: number) => String(v));
  const parts: string[] = [];

  for (const b of spec.bands ?? []) {
    const y0 = sy(clampY(b.to));
    const y1 = sy(clampY(b.from));
    parts.push(`<rect x="${PAD.left}" y="${f(y0)}" width="${W - PAD.left - PAD.right}" height="${f(Math.max(0, y1 - y0))}" style="fill:${b.color}"/>`);
  }
  for (const t of spec.y.ticks) {
    const y = f(sy(t));
    parts.push(`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${y}" y2="${y}" class="grid"/>`);
    parts.push(`<text x="${PAD.left - 6}" y="${y}" class="ylab">${e(fmt(t))}</text>`);
  }
  for (const t of spec.x.ticks) {
    const x = f(sx(t.v));
    parts.push(`<line x1="${x}" x2="${x}" y1="${H - PAD.bottom}" y2="${H - PAD.bottom + 4}" class="axis"/>`);
    parts.push(`<text x="${x}" y="${H - 8}" class="xlab">${e(t.label)}</text>`);
  }
  for (const a of spec.areas ?? []) {
    if (a.lower.length < 2) continue;
    const top = a.upper.map(([x, y]) => `${f(sx(x))},${f(sy(clampY(y)))}`);
    const bottom = [...a.lower].reverse().map(([x, y]) => `${f(sx(x))},${f(sy(clampY(y)))}`);
    parts.push(`<polygon points="${[...top, ...bottom].join(" ")}" style="fill:${a.color};opacity:${a.opacity}"/>`);
  }
  for (const r of spec.refLines ?? []) {
    const y = f(sy(r.y));
    parts.push(`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${y}" y2="${y}" class="ref"/>`);
    parts.push(`<text x="${W - PAD.right + 4}" y="${y}" class="reflab">${e(r.label)}</text>`);
  }
  for (const s of spec.series) {
    const pts = s.points.map(([x, y]) => [x, clampY(y)] as Point);
    if (s.style === "dots") {
      pts.forEach(([x, y], i) => {
        const title = s.titles?.[i];
        parts.push(`<circle cx="${f(sx(x))}" cy="${f(sy(y))}" r="${s.width ?? 2.6}" style="fill:${s.color}">${title ? `<title>${e(title)}</title>` : ""}</circle>`);
      });
    } else if (pts.length) {
      parts.push(
        `<path d="${path(pts, sx, sy, s.gap)}" style="fill:none;stroke:${s.color};stroke-width:${s.width ?? 2};stroke-linejoin:round;stroke-linecap:round${s.dashed ? ";stroke-dasharray:4 4" : ""}"/>`
      );
    }
  }
  for (const m of spec.markers ?? []) {
    const x = f(sx(m.x));
    parts.push(`<line x1="${x}" x2="${x}" y1="${H - PAD.bottom - 10}" y2="${H - PAD.bottom}" style="stroke:${m.color};stroke-width:3;stroke-linecap:round"><title>${e(m.title)}</title></line>`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${e(spec.label)}" class="chart">${parts.join("")}</svg>`;
}

export function legend(items: { label: string; color: string; kind?: "line" | "dot" | "box" }[]): string {
  return `<div class="legend">${items
    .map((i) => {
      const swatch =
        i.kind === "dot"
          ? `<span class="sw dot" style="background:${i.color}"></span>`
          : i.kind === "box"
            ? `<span class="sw box" style="background:${i.color}"></span>`
            : `<span class="sw line" style="background:${i.color}"></span>`;
      return `<span>${swatch}${e(i.label)}</span>`;
    })
    .join("")}</div>`;
}

// One horizontal bar split into parts (time in ranges).
export function stackedBar(parts: { label: string; value: number; color: string; title: string }[]): string {
  return `<div class="stack">${parts
    .filter((p) => p.value > 0)
    .map((p) => `<span style="flex:${p.value};background:${p.color}" title="${e(p.title)}"></span>`)
    .join("")}</div>`;
}

export function barChart(spec: {
  label: string;
  bars: { label: string; value: number; title: string; color: string }[];
  max: number;
  goal?: { value: number; label: string };
  format: (v: number) => string;
}): string {
  const H = 180;
  const n = spec.bars.length || 1;
  const slot = (W - PAD.left - PAD.right) / n;
  const sy = scale(0, spec.max, H - PAD.bottom, PAD.top);
  const parts: string[] = [];
  for (const t of [0, spec.max / 2, spec.max]) {
    parts.push(`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${f(sy(t))}" y2="${f(sy(t))}" class="grid"/>`);
    parts.push(`<text x="${PAD.left - 6}" y="${f(sy(t))}" class="ylab">${e(spec.format(t))}</text>`);
  }
  spec.bars.forEach((b, i) => {
    const x = PAD.left + i * slot + slot * 0.18;
    const y = sy(Math.min(spec.max, b.value));
    parts.push(`<rect x="${f(x)}" y="${f(y)}" width="${f(slot * 0.64)}" height="${f(H - PAD.bottom - y)}" rx="3" style="fill:${b.color}"><title>${e(b.title)}</title></rect>`);
    if (n <= 16 || i % 2 === 0) parts.push(`<text x="${f(x + slot * 0.32)}" y="${H - 8}" class="xlab">${e(b.label)}</text>`);
  });
  if (spec.goal) {
    const y = f(sy(spec.goal.value));
    parts.push(`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${y}" y2="${y}" class="ref"/>`);
    parts.push(`<text x="${W - PAD.right + 4}" y="${y}" class="reflab">${e(spec.goal.label)}</text>`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${e(spec.label)}" class="chart">${parts.join("")}</svg>`;
}

// GitHub-style grid: one column per week, Monday at the top.
export function calendar(spec: {
  label: string;
  end: string;
  weeks: number;
  cell: (day: string) => { level: number; title: string } | null;
}): string {
  const size = 12;
  const gapPx = 3;
  const left = 26;
  const top = 16;
  const endMs = Date.parse(`${spec.end}T00:00:00Z`);
  const endDow = (new Date(endMs).getUTCDay() + 6) % 7; // Monday = 0
  const startMs = endMs - (endDow + (spec.weeks - 1) * 7) * DAY_MS;
  const parts: string[] = [];
  let lastMonth = -1;
  for (let w = 0; w < spec.weeks; w++) {
    const weekStart = new Date(startMs + w * 7 * DAY_MS);
    if (weekStart.getUTCMonth() !== lastMonth) {
      lastMonth = weekStart.getUTCMonth();
      parts.push(`<text x="${left + w * (size + gapPx)}" y="10" class="callab">${weekStart.toLocaleString("en", { month: "short", timeZone: "UTC" })}</text>`);
    }
    for (let d = 0; d < 7; d++) {
      const ms = startMs + (w * 7 + d) * DAY_MS;
      if (ms > endMs) break;
      const day = new Date(ms).toISOString().slice(0, 10);
      const c = spec.cell(day);
      parts.push(
        `<rect x="${left + w * (size + gapPx)}" y="${top + d * (size + gapPx)}" width="${size}" height="${size}" rx="2.5" class="lvl${c ? c.level : "-none"}"><title>${e(c ? c.title : `${day}: no data`)}</title></rect>`
      );
    }
  }
  for (const [d, name] of [[0, "Mon"], [2, "Wed"], [4, "Fri"]] as const) {
    parts.push(`<text x="0" y="${top + d * (size + gapPx) + 10}" class="callab">${name}</text>`);
  }
  const width = left + spec.weeks * (size + gapPx);
  const height = top + 7 * (size + gapPx);
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${e(spec.label)}" class="chart cal">${parts.join("")}</svg>`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Month starts between two day-ms values; thinned so labels don't collide.
export function monthTicks(min: number, max: number): Tick[] {
  const ticks: Tick[] = [];
  const d = new Date(min);
  let m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  while (m.getTime() <= max) {
    const label = m.getUTCMonth() === 0 ? `${MONTHS[0]} ${m.getUTCFullYear()}` : MONTHS[m.getUTCMonth()];
    ticks.push({ v: m.getTime(), label });
    m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1));
  }
  const step = Math.ceil(ticks.length / 8);
  return ticks.filter((_, i) => i % step === 0);
}

// Hours of a day as 12-hour clock labels.
export function hourLabel(hour: number): string {
  const h = ((Math.round(hour) % 24) + 24) % 24;
  if (h === 0) return "12am";
  if (h === 12) return "12pm";
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

export function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

// A y-range with a little headroom, starting at round numbers.
export function niceRange(values: number[], include: number[] = []): { min: number; max: number; ticks: number[] } {
  const all = [...values, ...include];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.08;
  const ticks = niceTicks(lo - pad, hi + pad);
  return { min: Math.min(lo - pad, ticks[0]), max: Math.max(hi + pad, ticks.at(-1)!), ticks };
}

export function shortDate(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
