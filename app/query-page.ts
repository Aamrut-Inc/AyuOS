import { agentRuntime } from "../agent/index";
import { askQuickSql, runQuickSql } from "../agent/quick-sql";
import { layout } from "./pages";

// "Quick query": type a question, get the SQL and the table. The SQL can be
// edited and run again without the AI. Served on 127.0.0.1 behind the same
// Host/Origin checks as every other page.

const STYLE = `
  .q-form { display: flex; gap: 8px; }
  .q-form textarea, .q-sql { flex: 1; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line);
    background: var(--card); color: var(--text); font: inherit; resize: vertical; }
  .q-form textarea { min-height: 48px; }
  .q-sql { width: 100%; box-sizing: border-box; min-height: 160px; font: 12.5px/1.5 ui-monospace, Menlo, monospace; }
  .q-status { color: var(--muted); font-size: 13px; margin: 12px 0; min-height: 18px; }
  .q-status.err { color: var(--bad); }
  .q-note { margin: 0 0 10px; }
  .q-table { overflow: auto; max-height: 60vh; }
  .q-table table { font-variant-numeric: tabular-nums; }
  .q-table td.num { text-align: right; }
  .q-actions { display: flex; gap: 8px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
  .q-actions button.plain { border: 1px solid var(--line); background: none; color: var(--text); border-radius: 9px; padding: 7px 12px; cursor: pointer; font: inherit; font-size: 14px; }
  .suggestions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .suggestions button { border: 1px solid var(--line); background: var(--card); color: var(--text); border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit; font-size: 13px; }
  .suggestions button:hover { border-color: var(--brand); }
  #q-result[hidden] { display: none; }
`;

const SCRIPT = String.raw`
const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
let last = null;
let timer = null;

function status(text, err) {
  const el = $("#q-status");
  el.textContent = text;
  el.className = "q-status" + (err ? " err" : "");
}

function busy(label) {
  const t0 = Date.now();
  clearInterval(timer);
  status(label);
  timer = setInterval(() => status(label + " " + Math.round((Date.now() - t0) / 1000) + " s"), 1000);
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
$("#q-question").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } });
$("#q-rerun").addEventListener("click", rerun);
$("#q-copy").addEventListener("click", () => navigator.clipboard.writeText($("#q-sql").value));
$("#q-csv").addEventListener("click", csv);
const fromUrl = new URLSearchParams(location.search).get("q");
if (fromUrl) { $("#q-question").value = fromUrl; ask(); }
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
    <h1>Quick query</h1>
    <p class="lede">Ask for numbers. The AI writes one database query and the app runs it read-only on this Mac. You see the table and the SQL, nothing else. The AI never sees your results.</p>
    <div class="card">
      <div class="q-form">
        <textarea id="q-question" rows="2" placeholder="e.g. average glucose per week for the last 4 weeks"></textarea>
        <button id="q-ask" class="btn">Run</button>
      </div>
      <div class="suggestions">${SUGGESTIONS.map((s) => `<button type="button">${s}</button>`).join("")}</div>
      <div id="q-status" class="q-status"></div>
    </div>
    <div id="q-result" hidden>
      <div class="card">
        <p id="q-note" class="q-note"></p>
        <div id="q-table" class="q-table"></div>
        <div class="q-actions"><button id="q-csv" class="plain" type="button">Download CSV</button></div>
      </div>
      <div class="card">
        <h3 style="margin:0 0 8px">SQL</h3>
        <textarea id="q-sql" class="q-sql" spellcheck="false"></textarea>
        <div class="q-actions">
          <button id="q-rerun" class="btn" type="button">Run this SQL</button>
          <button id="q-copy" class="plain" type="button">Copy</button>
          <span class="meta" style="margin:0">Edit and run again: no AI involved. Read-only, agent views only, 15 s limit.</span>
        </div>
      </div>
    </div>`;
  return layout("Quick query · AyuOS", body, SCRIPT, "/query");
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
