import { agentRuntime } from "../agent/index";
import { askQuickSql, runQuickSql } from "../agent/quick-sql";
import { icon, layout } from "./pages";

// "Quick query": type a question, get the SQL and the table. The SQL can be
// edited and run again without the AI. Served on 127.0.0.1 behind the same
// Host/Origin checks as every other page.

const STYLE = `
  .q-composer { display: flex; align-items: flex-end; gap: 12px; padding: 7px 7px 7px 24px; border-radius: 28px; background: var(--card); box-shadow: var(--sh-composer, var(--sh-card)); }
  .q-composer textarea { flex: 1; resize: none; border: 0; background: none; padding: 11px 0; font: inherit; font-size: 16px; line-height: 1.45; min-height: 24px; max-height: 160px; color: var(--ink); }
  .q-composer textarea:focus { outline: none; }
  .q-composer .send { width: 44px; height: 44px; border-radius: 50%; background: var(--ink); color: var(--on-ink); border: 0; display: grid; place-items: center; cursor: pointer; flex: none; font-size: 18px; }
  .q-composer .send:disabled { opacity: .5; cursor: default; }
  .suggestions { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 0; }
  .suggestions button { border: 0; background: var(--card-ghost); color: var(--ink-2); border-radius: 999px; padding: 7px 14px; cursor: pointer; font: inherit; font-size: 13px; }
  .suggestions button:hover { background: var(--card); color: var(--ink); }
  .q-status { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; margin: 14px 4px; min-height: 18px; }
  .q-status.err { color: var(--bad-ink); }
  .q-note { margin: 0 0 6px; font-size: 18px; font-weight: 500; letter-spacing: -0.015em; line-height: 1.35; }
  .q-note:empty { display: none; }
  .q-table { overflow: auto; max-height: 62vh; }
  .q-table table { font-variant-numeric: tabular-nums; margin-top: 4px; }
  .q-table th { position: sticky; top: 0; background: var(--card); }
  .q-table td.num { text-align: right; }
  .q-sql { width: 100%; box-sizing: border-box; min-height: 200px; font: 12.5px/1.55 ui-monospace, "SF Mono", Menlo, monospace; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 14px; resize: vertical; }
  .q-actions { display: flex; gap: 10px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
  #q-result { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 14px; align-items: start; }
  #q-result[hidden] { display: none; }
  .q-foot { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; font-size: 12.5px; color: var(--muted); margin: 18px 4px 0; }
  .q-foot details { max-width: 640px; }
  .q-foot summary { font-size: 12.5px; }
  .q-foot p { margin: 8px 0 0; line-height: 1.5; }
  .keycard { max-width: 560px; margin: 2vh auto 0; }
  .keycard .row { display: flex; gap: 8px; margin-top: 14px; }
  .keycard input { flex: 1; padding: 11px 14px; font-size: 15px; }
  #setup:not([hidden]) ~ * { display: none !important; }
  .settings-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
  .settings-grid label { display: flex; flex-direction: column; gap: 6px; }
  .settings-grid input { width: 100%; box-sizing: border-box; }
  .settings-msg { font-size: 12.5px; color: var(--muted); min-height: 16px; margin-top: 10px; }
  @media (max-width: 900px) { .settings-grid { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 900px) { #q-result { grid-template-columns: minmax(0, 1fr); } }
`;

const SCRIPT = String.raw`
const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
let last = null;
let timer = null;

function status(text, err, spin) {
  const el = $("#q-status");
  el.innerHTML = (spin ? '<span class="spinner"></span>' : "") + esc(text);
  el.className = "q-status" + (err ? " err" : "");
}

function busy(label) {
  const t0 = Date.now();
  clearInterval(timer);
  status(label, false, true);
  timer = setInterval(() => status(label + " " + Math.round((Date.now() - t0) / 1000) + " s", false, true), 1000);
}

function show(r) {
  clearInterval(timer);
  last = r;
  $("#q-result").hidden = false;
  $("#q-note").textContent = r.note || "";
  if (r.sql) $("#q-sql").value = r.sql;
  if (!r.ok) {
    $("#q-table").innerHTML = "";
    status(r.error || "Something went wrong.", true);
    return;
  }
  const secs = (ms) => (ms / 1000).toFixed(1) + " s";
  status(r.rows.length + " row" + (r.rows.length === 1 ? "" : "s") + (r.truncated ? " (first 1,000 shown)" : "") +
    " · " + (r.ms.model ? "writing the SQL " + secs(r.ms.model) + ", " : "") + "running it " + secs(r.ms.db));
  if (!r.rows.length) { $("#q-table").innerHTML = "<p class='meta'>The query ran and returned no rows.</p>"; return; }
  const num = (v) => typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v));
  let html = "<table><thead><tr>" + r.columns.map((c) => "<th>" + esc(c) + "</th>").join("") + "</tr></thead><tbody>";
  for (const row of r.rows) {
    html += "<tr>" + r.columns.map((c) => {
      const v = row[c];
      const shown = v === null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
      return "<td" + (num(v) ? " class='num'" : "") + ">" + esc(shown) + "</td>";
    }).join("") + "</tr>";
  }
  $("#q-table").innerHTML = html + "</tbody></table>";
}

async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ ok: false, error: "The app sent back an unexpected reply." }));
  if (!res.ok && data.ok === undefined) data.ok = false;
  return data;
}

async function ask() {
  const question = $("#q-question").value.trim();
  if (!question) return;
  $("#q-ask").disabled = true;
  busy("Writing the SQL...");
  try { show(await post("/api/query/ask", { question })); }
  catch { clearInterval(timer); status("Couldn't reach the app.", true); }
  finally { $("#q-ask").disabled = false; }
}

async function rerun() {
  const sql = $("#q-sql").value.trim();
  if (!sql) return;
  busy("Running...");
  try { show({ note: last?.note, ...(await post("/api/query/run", { sql })) }); }
  catch { clearInterval(timer); status("Couldn't reach the app.", true); }
}

function csv() {
  if (!last?.rows?.length) return;
  const cell = (v) => { const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const text = [last.columns.join(","), ...last.rows.map((r) => last.columns.map((c) => cell(r[c])).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = "ayuos-query.csv";
  a.click();
}

$("#q-ask").addEventListener("click", ask);
$("#q-question").addEventListener("input", (e) => { e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; });
$("#q-question").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } });
$("#q-rerun").addEventListener("click", rerun);
$("#q-copy").addEventListener("click", () => navigator.clipboard.writeText($("#q-sql").value));
$("#q-csv").addEventListener("click", csv);
// AI key and model: the same settings the assistant used, kept in Keychain
// and the agent settings table.
let models = null;
async function loadSettings() {
  const res = await fetch("/api/agent/settings");
  const s = await res.json().catch(() => ({}));
  if (!res.ok) { $("#setup").hidden = false; $("#setup-text").textContent = s.error || "The AI isn't available."; return false; }
  models = s.models;
  $("#key-status").textContent = s.keys.openai ? "saved (" + s.keys.openai + ")" : "not set";
  $("#setup").hidden = Boolean(s.keys.openai || s.models.strong.provider !== "openai");
  $("#model").value = s.models.strong.model;
  $("#tz").value = s.timezone.source === "user" ? s.timezone.value : "";
  $("#tz").placeholder = "Follow this Mac (" + s.timezone.system + ")";
  return $("#setup").hidden;
}
async function saveSettings(extra, msgEl) {
  const body = { timezone: $("#tz").value.trim() || null, ...extra };
  if (models && $("#model").value.trim()) body.models = { fast: models.fast, strong: { ...models.strong, model: $("#model").value.trim() } };
  const res = await fetch("/api/agent/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  msgEl.textContent = res.ok ? "Saved." : (out.error || "Couldn't save.");
  if (res.ok) await loadSettings();
  return res.ok;
}
$("#setup-save").addEventListener("click", async () => {
  const key = $("#setup-key").value.trim(); if (!key) return;
  if (await saveSettings({ openai_api_key: key }, $("#setup-msg"))) { $("#setup-key").value = ""; $("#q-question").focus(); }
});
$("#save-key").addEventListener("click", async () => {
  const key = $("#key").value.trim();
  if (await saveSettings(key ? { openai_api_key: key } : {}, $("#settings-msg"))) $("#key").value = "";
});
$("#settings").addEventListener("toggle", async () => {
  if (!$("#settings").open || $("#models-list").children.length) return;
  const res = await fetch("/api/agent/models"); const out = await res.json().catch(() => ({}));
  if (res.ok) $("#models-list").innerHTML = out.models.map((m) => "<option value='" + esc(m) + "'>").join("");
});

const ready = loadSettings();
const fromUrl = new URLSearchParams(location.search).get("q");
if (fromUrl) { $("#q-question").value = fromUrl; ready.then((ok) => ok && ask()); }
for (const b of document.querySelectorAll(".suggestions button")) b.addEventListener("click", () => { $("#q-question").value = b.textContent; ask(); });
`;

const SUGGESTIONS = [
  "Average glucose and time in range each week for the last 4 weeks",
  "Average sleep hours per month this year",
  "My 10 highest step days",
  "Resting heart rate by month"
];

export function queryPage(): string {
  const body = `
    <style>${STYLE}</style>
    <div class="page-head">
      <div><span class="eyebrow">Ask</span><h1>Ask for numbers</h1>
      <p class="lede">The AI writes one database query and the app runs it read-only on this Mac. You see the table and the SQL, nothing else. The AI never sees your results.</p></div>
    </div>
    <div id="setup" class="card keycard" hidden>
      <div class="card-head"><div class="icon">${icon("lock")}</div><h3>Add your AI key to start</h3></div>
      <p class="meta" id="setup-text">Ask uses OpenAI to turn your question into a database query. Paste an OpenAI API key; it's saved in this Mac's Keychain.</p>
      <div class="row"><input id="setup-key" type="password" placeholder="sk-..." autocomplete="off" aria-label="OpenAI API key"><button id="setup-save" class="btn" type="button">Save</button></div>
      <p class="settings-msg" id="setup-msg"></p>
    </div>
    <div class="q-composer">
      <textarea id="q-question" rows="1" placeholder="e.g. average glucose per week for the last 4 weeks" aria-label="Your question"></textarea>
      <button id="q-ask" class="send" aria-label="Run">↑</button>
    </div>
    <div class="suggestions">${SUGGESTIONS.map((s) => `<button type="button">${s}</button>`).join("")}</div>
    <div id="q-status" class="q-status" role="status"></div>
    <div id="q-result" hidden>
      <section class="card">
        <p id="q-note" class="q-note"></p>
        <div id="q-table" class="q-table"></div>
        <div class="q-actions"><button id="q-csv" class="btn secondary" type="button">Download CSV</button></div>
      </section>
      <section class="card soft">
        <div class="card-label"><span>The SQL</span><span>read-only · 15 s limit</span></div>
        <textarea id="q-sql" class="q-sql" spellcheck="false" aria-label="SQL"></textarea>
        <div class="q-actions">
          <button id="q-rerun" class="action" type="button">Run this SQL<span class="go">▶</span></button>
          <button id="q-copy" class="btn secondary" type="button">Copy</button>
        </div>
        <p class="meta" style="margin-top:10px">Edit and run again: no AI involved. Agent views only.</p>
      </section>
    </div>
    <div class="q-foot">
      <details>
        <summary>What's shared with OpenAI</summary>
        <p>Your question (with your name, birth date, ID numbers, phone, email and address removed), a description of the database tables, today's date, and any database error from a failed attempt. Your readings, results and records are never sent: the query runs here and only you see the table.</p>
      </details>
      <span>Information, not medical advice.</span>
    </div>
    <details id="settings" class="card soft" style="margin-top:18px">
      <summary>AI settings · key <span id="key-status"></span></summary>
      <div class="settings-grid" style="margin-top:14px">
        <label>OpenAI API key<input id="key" type="password" placeholder="Leave blank to keep" autocomplete="off"></label>
        <label>Model<input id="model" list="models-list" spellcheck="false"></label>
        <label>Time zone<input id="tz" placeholder="Follow this Mac"></label>
      </div>
      <datalist id="models-list"></datalist>
      <div class="q-actions"><button id="save-key" class="btn" type="button">Save settings</button></div>
      <p class="settings-msg" id="settings-msg"></p>
    </details>`;
  return layout("Ask · AyuOS", body, SCRIPT, "/query");
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

export async function handleQueryRequest(req: Request, url: URL): Promise<Response | null> {
  if (url.pathname === "/query" && req.method === "GET") return new Response(queryPage(), { headers: { "content-type": "text/html" } });
  if (url.pathname !== "/api/query/ask" && url.pathname !== "/api/query/run") return null;
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);

  let rt;
  try {
    rt = await agentRuntime();
  } catch (error) {
    return json({ ok: false, error: `The assistant's database isn't ready: ${error instanceof Error ? error.message : String(error)}` }, 503);
  }
  const body = (await req.json().catch(() => ({}))) as { question?: string; sql?: string };

  if (url.pathname === "/api/query/run") {
    const sql = String(body.sql ?? "").trim();
    if (!sql || sql.length > 20_000) return json({ ok: false, error: "Paste a query first (20,000 characters at most)." }, 400);
    const r = await runQuickSql(rt.db.ro, sql);
    return json(r.ok ? { ...r, sql, ms: { model: 0, db: r.ms, total: r.ms } } : { ok: false, sql, error: r.error });
  }

  const question = String(body.question ?? "").trim();
  if (!question || question.length > 2000) return json({ ok: false, error: "Type a question first (2,000 characters at most)." }, 400);
  // Same model as Ask AI's strong slot, with less thinking: one query, not an analysis.
  const models = await rt.models();
  const model = { ...models.strong, effort: "low" as const };
  try {
    return json(await askQuickSql({ ro: rt.db.ro, guard: rt.guard, adapter: rt.adapter(model.provider), model, signal: req.signal }, question));
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
