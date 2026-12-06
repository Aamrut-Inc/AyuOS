import type { SQL } from "bun";
import { CGM_PROVIDERS } from "./insights/data";
import { escapeHtml, formatWhen, icon } from "./pages";

// Today (/): a greeting, the last day of glucose, last night's numbers, and
// on the right what needs attention, setup progress and the sources.

export interface TodayData {
  nowT: number; // local wall clock, ms
  name: string | null;
  glucose: { provider: string; lastT: number; points: { t: number; v: number }[] } | null;
  sleep: { provider: string; day: string; hours: number } | null;
  heart: { provider: string; day: string; hrv: number | null; rhr: number | null } | null;
  today: string;
}

const PROVIDER: Record<string, string> = { oura: "Oura", whoop: "Whoop", dexcom: "Dexcom", libre: "Libre", apple_health: "Apple Health" };
const providerName = (p: string) => PROVIDER[p] ?? p;

export async function loadTodayData(sql: SQL): Promise<TodayData> {
  const [now] = await sql`SELECT (extract(epoch FROM agent.local_ts(now())) * 1000)::float8 AS t, agent.local_day(now())::text AS today`;
  // A name only from a real hospital record, never the Epic test patient.
  const [patient] = await sql`SELECT given_names FROM clinical.patient WHERE source NOT LIKE '%sandbox%' AND given_names IS NOT NULL LIMIT 1`;
  const given = patient?.given_names;
  const name = (Array.isArray(given) ? given[0] : typeof given === "string" ? given.replace(/^\{|\}$/g, "").split(/[ ,]/)[0] : null) || null;

  const [glucose, sleep, heart] = await Promise.all([loadGlucoseDay(sql), loadSleep(sql), loadHeart(sql)]);
  return { nowT: Number(now.t), today: now.today, name, glucose, sleep, heart };
}

async function loadGlucoseDay(sql: SQL): Promise<TodayData["glucose"]> {
  const [pick] = await sql`
    SELECT source_provider FROM timeseries.readings
    WHERE metric_type = 'cgm_glucose' AND source_provider IN ${sql(CGM_PROVIDERS as unknown as string[])}
    GROUP BY source_provider ORDER BY max(ts) DESC LIMIT 1`;
  if (!pick) return null;
  const provider: string = pick.source_provider;
  const [last] = await sql`
    SELECT max(ts) AS ts, (extract(epoch FROM agent.local_ts(max(ts))) * 1000)::float8 AS t
    FROM timeseries.readings WHERE metric_type = 'cgm_glucose' AND source_provider = ${provider}`;
  if (!last?.ts) return null;
  const rows = await sql`
    SELECT (extract(epoch FROM agent.local_ts(ts)) * 1000)::float8 AS t, value
    FROM timeseries.readings
    WHERE metric_type = 'cgm_glucose' AND source_provider = ${provider}
      AND ts > ${new Date(last.ts)}::timestamptz - interval '24 hours' AND ts <= ${new Date(last.ts)}
    ORDER BY ts`;
  return { provider, lastT: Number(last.t), points: rows.map((r: any) => ({ t: Number(r.t), v: Number(r.value) })) };
}

async function loadSleep(sql: SQL): Promise<TodayData["sleep"]> {
  const [row] = await sql`
    SELECT provider, day::text AS day, total_sleep_s FROM agent.v_sleep_nights
    WHERE total_sleep_s > 0 ORDER BY day DESC, total_sleep_s DESC LIMIT 1`;
  return row ? { provider: row.provider, day: row.day, hours: Number(row.total_sleep_s) / 3600 } : null;
}

async function loadHeart(sql: SQL): Promise<TodayData["heart"]> {
  // Whoop's come with each recovery; Oura's are the sleep's average HRV and
  // lowest heart rate. Whichever is newer.
  const [row] = await sql`
    SELECT * FROM (
      SELECT 'whoop' AS provider, day::text AS day, whoop_hrv_rmssd_ms AS hrv, whoop_resting_heart_rate AS rhr
      FROM agent.v_recovery_daily WHERE provider = 'whoop' AND (whoop_hrv_rmssd_ms IS NOT NULL OR whoop_resting_heart_rate IS NOT NULL)
      UNION ALL
      SELECT 'oura', day::text, oura_average_hrv_ms, lowest_heart_rate
      FROM agent.v_sleep_nights WHERE provider = 'oura' AND (oura_average_hrv_ms IS NOT NULL OR lowest_heart_rate IS NOT NULL)
    ) x ORDER BY day DESC LIMIT 1`;
  return row ? { provider: row.provider, day: row.day, hrv: row.hrv === null ? null : Number(row.hrv), rhr: row.rhr === null ? null : Number(row.rhr) } : null;
}

// ---------- Formatting ----------

const DAY = 86_400_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Local wall-clock ms are stored as if UTC, so read them with getUTC*.
export function clock(t: number): string {
  const d = new Date(t);
  const h = d.getUTCHours();
  return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`;
}
const hourLabel = (h: number) => (h === 0 ? "12 am" : h === 12 ? "12 pm" : h < 12 ? `${h} am` : `${h - 12} pm`);
const longDate = (t: number) => { const d = new Date(t); return `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const shortDay = (day: string) => { const d = new Date(day + "T00:00:00Z"); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`; };

function dayLabel(day: string, today: string): string {
  const diff = Math.round((Date.parse(today) - Date.parse(day)) / DAY);
  return diff === 0 ? "last night" : diff === 1 ? "yesterday" : shortDay(day);
}

function hm(hours: number): string {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return m === 60 ? `${h + 1}h 00m` : `${h}h ${String(m).padStart(2, "0")}m`;
}

const tone = (v: number) => (v > 180 ? "High" : v < 70 ? "Low" : "In range");
const toneClass = (v: number) => (v > 180 ? "high" : v < 70 ? "low" : "");

// ---------- The glucose card ----------

const W = 636;
const H = 120;

function glucoseCard(g: NonNullable<TodayData["glucose"]>, nowT: number): string {
  const end = g.lastT;
  const start = end - DAY;
  const hi = Math.max(260, ...g.points.map((p) => p.v + 10));
  const lo = 40;
  const x = (t: number) => ((t - start) / DAY) * W;
  const y = (v: number) => H - ((Math.min(Math.max(v, lo), hi) - lo) / (hi - lo)) * H;

  // Gaps over 20 minutes break the line.
  let d = "";
  let prev: number | null = null;
  for (const p of g.points) {
    d += `${prev === null || p.t - prev > 20 * 60_000 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
    prev = p.t;
  }
  const n = g.points.length;
  const inR = g.points.filter((p) => p.v >= 70 && p.v <= 180).length;
  const above = g.points.filter((p) => p.v > 180).length;
  const below = n - inR - above;
  const pct = (k: number) => (n ? Math.round((100 * k) / n) : 0);
  const [pIn, pAbove, pBelow] = [pct(inR), pct(above), pct(below)];

  const last = g.points.at(-1)!;
  const stale = nowT - end > 60 * 60_000;
  const lastLabel = stale
    ? `${nowT - end < DAY && new Date(nowT).getUTCDay() === new Date(end).getUTCDay() ? "Today" : WEEKDAYS[new Date(end).getUTCDay()]} ${clock(end)}, last reading`
    : clock(end);

  // Axis labels every 6 hours of local time.
  const ticks: string[] = [];
  const firstTick = Math.ceil(start / (6 * 3_600_000)) * 6 * 3_600_000;
  for (let t = firstTick; t <= end; t += 6 * 3_600_000) {
    const left = ((t - start) / DAY) * 100;
    if (left < 3 || left > 97) continue;
    ticks.push(`<span style="left:${left.toFixed(2)}%">${hourLabel(new Date(t).getUTCHours())}</span>`);
  }

  const pts = g.points.map((p) => [Math.round(x(p.t) * 10) / 10, Math.round(y(p.v) * 10) / 10, Math.round(p.v), clock(p.t)]);
  return `
  <section class="card glucose" aria-label="Glucose, last 24 hours">
    <div class="row" style="align-items:flex-start">
      <div>
        <span class="meta-line" style="font-size:14px">Glucose · <span id="g-label">${escapeHtml(lastLabel)}</span></span>
        <div style="display:flex;align-items:baseline;gap:8px"><span class="big-metric" id="g-value">${Math.round(last.v)}</span><span class="unit">mg/dL</span></div>
      </div>
      <span class="status-pill ${toneClass(last.v)}" id="g-tone">${tone(last.v)}</span>
    </div>
    <div class="g-chart">
      <svg id="g-svg" viewBox="0 0 ${W} ${H}" width="100%" tabindex="0" role="img" aria-label="Glucose over the last 24 hours. Use the arrow keys to step through readings."
           data-points='${JSON.stringify(pts)}' data-last-label="${escapeHtml(lastLabel)}" style="display:block;overflow:visible;cursor:crosshair">
        <defs>
          <linearGradient id="g-line" x1="0" x2="1"><stop offset="0" stop-color="var(--grad-a)"/><stop offset="1" stop-color="var(--grad-b)"/></linearGradient>
          <clipPath id="g-above"><rect x="0" y="-20" width="${W}" height="${(y(180) + 20).toFixed(1)}"/></clipPath>
        </defs>
        <rect x="0" y="${y(180).toFixed(1)}" width="${W}" height="${(y(70) - y(180)).toFixed(1)}" rx="10" fill="var(--brand)" fill-opacity=".07"/>
        <path d="${d}" fill="none" stroke="url(#g-line)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
        <path d="${d}" fill="none" stroke="var(--g-above)" stroke-width="2.75" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#g-above)"/>
        <g id="g-cursor" style="display:none"><line y1="-6" y2="${H + 6}" stroke="var(--ink)" stroke-width="1.5"/><circle r="5" fill="var(--card)" stroke="var(--ink)" stroke-width="2"/></g>
        <circle id="g-last" cx="${x(last.t).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="5" fill="var(--card)" stroke="var(--grad-b)" stroke-width="2.5"/>
      </svg>
      <div class="g-ticks" aria-hidden="true">${ticks.join("")}</div>
    </div>
    <div class="tir">
      <div class="tir-bar" role="img" aria-label="${pIn}% in range, ${pAbove}% above 180, ${pBelow}% below 70">
        ${pBelow ? `<div style="width:${pBelow}%;background:var(--hatch-low)"></div>` : ""}
        <div style="width:${pIn}%;background:var(--grad)"></div>
        <div style="flex:1;background:var(--hatch-above)"></div>
        <div class="tir-mark" style="left:${pBelow + pIn}%"></div>
      </div>
      <div class="row meta-line" style="font-size:13px">
        <span>In range <b class="num">${pIn}%</b></span>
        ${pBelow ? `<span>Below 70 <b class="num">${pBelow}%</b></span>` : ""}
        <span>Above 180 <b class="num">${pAbove}%</b></span>
      </div>
    </div>
    <p class="meta-line" style="margin:0">${escapeHtml(providerName(g.provider))} · last 24 hours of readings${stale ? ` up to ${escapeHtml(lastLabel.replace(", last reading", ""))}` : ""} · <a href="/insights">More charts</a></p>
  </section>`;
}

const GLUCOSE_SCRIPT = `
(() => {
  const svg = document.getElementById('g-svg');
  if (!svg) return;
  const pts = JSON.parse(svg.dataset.points);
  const cur = document.getElementById('g-cursor'), lastDot = document.getElementById('g-last');
  const value = document.getElementById('g-value'), label = document.getElementById('g-label'), toneEl = document.getElementById('g-tone');
  const tone = (v) => v > 180 ? ['High', 'high'] : v < 70 ? ['Low', 'low'] : ['In range', ''];
  let i = null;
  function show(k) {
    i = k;
    if (k === null) {
      cur.style.display = 'none'; lastDot.style.display = '';
      const p = pts[pts.length - 1];
      value.textContent = p[2]; label.textContent = svg.dataset.lastLabel;
      const t = tone(p[2]); toneEl.textContent = t[0]; toneEl.className = 'status-pill ' + t[1];
      return;
    }
    const p = pts[k];
    cur.style.display = ''; lastDot.style.display = 'none';
    cur.querySelector('line').setAttribute('x1', p[0]); cur.querySelector('line').setAttribute('x2', p[0]);
    cur.querySelector('circle').setAttribute('cx', p[0]); cur.querySelector('circle').setAttribute('cy', p[1]);
    value.textContent = p[2]; label.textContent = p[3];
    const t = tone(p[2]); toneEl.textContent = t[0]; toneEl.className = 'status-pill ' + t[1];
  }
  function nearest(px) {
    let best = 0;
    for (let k = 1; k < pts.length; k++) if (Math.abs(pts[k][0] - px) < Math.abs(pts[best][0] - px)) best = k;
    return best;
  }
  svg.addEventListener('mousemove', (e) => {
    const r = svg.getBoundingClientRect();
    show(nearest((e.clientX - r.left) / r.width * ${W}));
  });
  svg.addEventListener('mouseleave', () => show(null));
  svg.addEventListener('blur', () => show(null));
  svg.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const step = e.shiftKey ? 12 : 1;
    const k = i === null ? pts.length - 1 : i + (e.key === 'ArrowRight' ? step : -step);
    show(Math.max(0, Math.min(pts.length - 1, k)));
  });
})();
`;

const TODAY_STYLE = `
  .today { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); gap: 18px; }
  .today-hello { padding: 6px 6px 10px; }
  .today-hello h1 { font-size: 54px; line-height: 1.02; }
  .glucose { display: flex; flex-direction: column; gap: 18px; padding: 24px 28px 26px; margin: 0; }
  .g-chart { position: relative; }
  .g-ticks { position: relative; height: 18px; margin-top: 10px; font-size: 12px; color: var(--faint); }
  .g-ticks span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
  .tir { display: flex; flex-direction: column; gap: 10px; padding-top: 4px; }
  .tir-bar { display: flex; height: 22px; border-radius: 999px; overflow: hidden; position: relative; }
  .tir-mark { position: absolute; top: -4px; bottom: -4px; width: 2px; background: var(--ink); border-radius: 1px; }
  .tir b { color: var(--ink); font-weight: 600; font-size: 15px; }
  .metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
  .metrics .card { margin: 0; border-radius: 22px; padding: 18px 20px; display: flex; flex-direction: column; gap: 4px; }
  .setup-head { padding: 22px 24px 18px; display: flex; justify-content: space-between; align-items: flex-end; }
  .setup-count { font-size: 40px; font-weight: 500; letter-spacing: -0.04em; line-height: 1; }
  .setup-count span { color: var(--ring); }
  @media (max-width: 900px) { .today { grid-template-columns: minmax(0, 1fr); } .today-hello h1 { font-size: 38px; } }
  @media (max-width: 560px) { .metrics { grid-template-columns: minmax(0, 1fr); } }
`;

// ---------- Right column pieces (data from the server's source summary) ----------

export interface AttentionItem {
  level: "bad" | "warn" | "ok";
  title: string;
  sub: string;
  action?: { label: string; href: string; post?: boolean };
}

export function alertPills(items: AttentionItem[]): string {
  return items
    .map((a) => {
      const action = a.action
        ? a.action.post
          ? `<form method="post" action="${a.action.href}" style="margin:0"><button class="action light" type="submit">${escapeHtml(a.action.label)}<span class="go">→</span></button></form>`
          : `<a class="action light" href="${escapeHtml(a.action.href)}">${escapeHtml(a.action.label)}<span class="go">→</span></a>`
        : "";
      return `<div class="alert-pill" role="${a.level === "ok" ? "status" : "alert"}"><span class="dot ${a.level}"></span><div class="what"><span class="t">${escapeHtml(a.title)}</span><span class="s">${escapeHtml(a.sub)}</span></div>${action}</div>`;
    })
    .join("");
}

export interface SetupState {
  wearable: boolean;
  hospital: boolean;
  labs: boolean;
}

export function setupCard(s: SetupState): string {
  const steps = [
    { title: "AyuOS is running", sub: "It keeps collecting in the background", done: true, href: "/help#getting-started" },
    { title: "Connect your wearable", sub: s.wearable ? "Connected" : "Oura, Whoop, Dexcom or Libre", done: s.wearable, href: "/sources#wearables" },
    { title: "Add your hospital", sub: s.hospital ? "Records downloaded" : "Log in with MyChart", done: s.hospital, href: "/hospitals" },
    { title: "Add lab reports", sub: s.labs ? "Uploaded" : "Optional · drop PDFs", done: s.labs, href: "/labs" },
    { title: "See everything in one place", sub: "Your record is ready", done: s.wearable && s.hospital && s.labs, href: "/record" }
  ];
  const done = steps.filter((x) => x.done).length;
  const row = (x: (typeof steps)[number]) =>
    `<a class="check-row" href="${x.href}"><span class="txt"><span class="t">${x.title}</span><span class="s">${x.sub}</span></span>${x.done ? '<span class="tick" aria-label="Done">✓</span>' : '<span class="tick empty" aria-label="Not done"></span>'}</a>`;
  if (done === steps.length) {
    return `<details class="card" style="padding:0;overflow:hidden;margin:0"><summary style="padding:18px 24px;list-style:none;display:flex;justify-content:space-between;align-items:center"><span style="display:flex;gap:10px;align-items:center;color:var(--ink);font-size:15px;font-weight:500"><span class="tick">✓</span>All set up</span><span style="font-size:13px">Show steps</span></summary>${steps.map(row).join("")}</details>`;
  }
  const todo = steps.filter((x) => !x.done);
  const recent = steps.filter((x) => x.done).reverse();
  const shown = [...todo, ...recent].slice(0, 3);
  const left = steps.length - done;
  return `
    <section class="card" style="padding:0;overflow:hidden;margin:0" aria-label="Getting set up">
      <div class="setup-head">
        <div><span class="meta-line" style="font-size:14px">Getting set up</span><div style="font-size:20px;font-weight:500;letter-spacing:-0.02em">${left === 1 ? "One step left" : `${left} steps left`}</div></div>
        <span class="setup-count">${done}<span>/${steps.length}</span></span>
      </div>
      ${shown.map(row).join("")}
    </section>`;
}

export interface SourceCircle {
  key: string;
  name: string;
  state: "live" | "off" | "bad" | "warn";
  href: string;
}

export function sourcesCard(circles: SourceCircle[], syncedAt: string | null): string {
  return `
    <section class="card soft" style="margin:0;display:flex;flex-direction:column;gap:16px" aria-label="Sources">
      <div class="row" style="font-size:14px"><span class="meta-line" style="font-size:14px">Sources</span><span style="color:var(--ink-2)">${syncedAt ? `Synced ${formatWhen(syncedAt)}` : "Not synced yet"}</span></div>
      <div class="sources">
        ${circles
          .map(
            (c) =>
              `<a class="src${c.state === "off" ? " off" : ""}" href="${c.href}" title="${escapeHtml(c.name)}: ${c.state === "live" ? "connected" : c.state === "off" ? "not connected" : c.state === "bad" ? "needs you" : "not syncing"}"><span class="c">${icon(c.key)}${c.state === "bad" || c.state === "warn" ? `<span class="dot ${c.state}"></span>` : ""}</span>${escapeHtml(c.name)}</a>`
          )
          .join("")}
      </div>
    </section>`;
}

// ---------- The page ----------

export function renderToday(data: TodayData, right: { attention: AttentionItem[]; setup: SetupState; circles: SourceCircle[]; syncedAt: string | null }): string {
  const hour = new Date(data.nowT).getUTCHours();
  const greeting = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  // One line of good news or a neutral fact, never a scolding.
  let summary = "";
  const g = data.glucose;
  const fresh = g && data.nowT - g.lastT < 2 * 3_600_000;
  if (data.sleep && data.sleep.day === data.today && data.sleep.hours >= 7) summary = "You slept well last night.";
  else if (g && fresh) {
    const n = g.points.length;
    const pIn = n ? Math.round((100 * g.points.filter((p) => p.v >= 70 && p.v <= 180).length) / n) : 0;
    if (pIn >= 70) summary = `Glucose ${pIn}% in range today.`;
  }

  const metric = (label: string, value: string, unit: string, sub: string) =>
    `<div class="card soft"><span class="meta-line" style="font-size:13px">${label}</span><span class="card-metric">${value}${unit ? ` <span class="unit">${unit}</span>` : ""}</span><span class="meta-line">${escapeHtml(sub)}</span></div>`;
  const h = data.heart;
  const metrics =
    data.sleep || h
      ? `<div class="metrics">
        ${data.sleep ? metric("Sleep", hm(data.sleep.hours), "", `${providerName(data.sleep.provider)} · ${dayLabel(data.sleep.day, data.today)}`) : metric("Sleep", "—", "", "No sleep data yet")}
        ${h?.hrv != null ? metric("HRV", String(Math.round(h.hrv)), "ms", `${providerName(h.provider)} · ${dayLabel(h.day, data.today)}`) : metric("HRV", "—", "", "No HRV yet")}
        ${h?.rhr != null ? metric("Resting HR", String(Math.round(h.rhr)), "bpm", `${providerName(h.provider)} · ${dayLabel(h.day, data.today)}`) : metric("Resting HR", "—", "", "No heart rate yet")}
      </div>`
      : "";

  const left = `
    <div class="stack" style="gap:18px">
      <div class="today-hello">
        <span class="eyebrow">${longDate(data.nowT)}</span>
        <h1>${greeting}${data.name ? `, ${escapeHtml(data.name)}` : ""}.${summary ? `<br>${escapeHtml(summary)}` : ""}</h1>
      </div>
      ${
        g && g.points.length >= 2
          ? glucoseCard(g, data.nowT)
          : `<section class="card" style="margin:0"><h3>Your day appears here</h3><p class="meta">Connect a glucose sensor or a wearable and today's readings show up on this page.</p><a class="action" href="/sources">Connect a source<span class="go">→</span></a></section>`
      }
      ${metrics}
    </div>`;

  const rightCol = `
    <div class="stack" style="gap:18px">
      ${right.attention.length ? `<div class="stack" style="gap:10px">${alertPills(right.attention)}</div>` : ""}
      ${setupCard(right.setup)}
      ${sourcesCard(right.circles, right.syncedAt)}
    </div>`;

  return `<style>${TODAY_STYLE}</style><div class="today">${left}${rightCol}</div><script>${GLUCOSE_SCRIPT}</script>`;
}
