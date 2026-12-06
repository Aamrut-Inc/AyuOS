import { layout } from "./pages";

// The "Ask AI" screen: chat with the health assistant about this Mac's data.
// All rendering happens here in the page; the server streams events from
// /api/agent/turn. Answers are markdown, rendered after HTML-escaping.

const STYLE = `
  .agent { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 18px; min-height: calc(100vh - 170px); }
  .agent-side { display: flex; flex-direction: column; gap: 12px; padding-bottom: 12px; }
  .conv-card { background: var(--card-soft); border-radius: 24px; padding: 10px; }
  .conv-list { list-style: none; margin: 0; padding: 0; max-height: 46vh; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
  .conv-list li { display: flex; align-items: center; border-radius: 16px; }
  .conv-list a { flex: 1; min-width: 0; display: block; padding: 11px 14px; border-radius: 16px; color: var(--ink-2); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .conv-list a:hover { text-decoration: none; color: var(--ink); }
  .conv-list li:has(a.active) { background: var(--card); }
  .conv-list a.active { color: var(--ink); font-weight: 500; }
  .conv-list button { border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 12px; padding: 6px 10px; opacity: 0; }
  .conv-list li:hover button, .conv-list button:focus-visible { opacity: 1; }
  .conv-empty { font-size: 13px; color: var(--muted); padding: 10px 14px; }
  .side-foot { margin-top: auto; display: flex; flex-direction: column; gap: 10px; padding: 0 4px; }
  .privacy { font-size: 12.5px; line-height: 1.5; color: var(--muted); padding: 0 4px; }
  .settings { background: var(--card); border-radius: 22px; padding: 12px 16px; }
  .settings[open] { padding-bottom: 16px; }
  .settings > summary { font-size: 14px; font-weight: 500; color: var(--ink); }
  .settings label { display: block; font-size: 12.5px; color: var(--muted); margin: 10px 0 4px; }
  .settings input, .settings select { width: 100%; padding: 8px 10px; }
  .settings .row input { flex: 1; }
  .fine { font-size: 12px; color: var(--muted); }
  .fact { display: flex; gap: 8px; align-items: flex-start; padding: 6px 0; border-top: .5px solid var(--line); font-size: 13px; }
  .fact span { flex: 1; }
  .fact .btn { padding: 4px 10px; font-size: 12px; }

  .chat { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-width: 0; }
  .messages { max-width: 680px; width: 100%; margin: 0 auto; padding: 14px 8px 24px; display: flex; flex-direction: column; gap: 22px; }
  .msg.user { align-self: flex-end; background: var(--card); padding: 12px 20px; border-radius: 24px; font-size: 15px; max-width: 85%; white-space: pre-wrap; box-shadow: var(--sh-card); }
  .answer { display: flex; flex-direction: column; gap: 14px; animation: ayufade .3s ease; }
  .answer-head { font-size: 34px; font-weight: 500; letter-spacing: -0.035em; line-height: 1.12; text-wrap: balance; padding: 4px 4px 0; margin: 0; }
  .answer-head strong { font-weight: 600; }
  .answer-body { padding: 0 4px; font-size: 16px; line-height: 1.55; color: var(--ink-2); }
  .answer-body p { margin: 0 0 10px; } .answer-body p:last-child { margin-bottom: 0; }
  .answer-body ul { margin: 4px 0 10px; padding-left: 20px; }
  .answer-body h4 { margin: 12px 0 4px; font-size: 16px; font-weight: 600; color: var(--ink); }
  .answer-body code { font-size: 13px; }
  .answer-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 0 2px; }
  .src-chip { font-size: 12.5px; }
  .src-chip > summary { list-style: none; padding: 6px 12px; border-radius: 999px; background: var(--card-soft); color: var(--ink); font-size: 12.5px; }
  .src-chip > summary::-webkit-details-marker { display: none; }
  .src-chip[open] > summary { background: var(--card); }
  .src-chip .detail { margin-top: 6px; background: var(--card); border-radius: 14px; padding: 10px 12px; color: var(--ink-2); max-width: 520px; }
  .src-chip a { color: var(--brand); }
  .calc > summary { list-style: none; color: var(--muted); font-size: 12.5px; padding: 6px 8px; }
  .calc > summary::-webkit-details-marker { display: none; }
  .calc[open] { flex-basis: 100%; }
  .calc pre { margin: 8px 0 0; background: var(--card); }
  .calc p { font-size: 13px; color: var(--ink-2); margin: 6px 4px 0; }
  .fb { display: inline-flex; gap: 2px; margin-left: auto; }
  .fb button { border: 0; background: none; border-radius: 999px; padding: 4px 8px; cursor: pointer; opacity: .55; font-size: 13px; }
  .fb button:hover, .fb button.chosen { opacity: 1; background: var(--card-soft); }
  .bubble { background: var(--card); border-radius: 28px; padding: 22px 24px; box-shadow: var(--sh-card); font-size: 16px; line-height: 1.55; }
  .bubble p { margin: 0 0 8px; } .bubble p:last-child { margin: 0; }
  .bubble .opts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .bubble .opts button { border: 0; background: var(--chip); color: var(--ink); border-radius: 999px; padding: 8px 14px; font: inherit; font-size: 14px; cursor: pointer; }
  .bubble .opts button:hover { background: var(--brand-soft); }
  .bubble.error { background: var(--card-soft); box-shadow: none; }
  .bubble.urgent { background: var(--bad); color: #fff; box-shadow: 0 8px 30px color-mix(in srgb, var(--bad) 35%, transparent); }
  .bubble.urgent a { color: #fff; text-decoration: underline; }
  .bubble.urgent .eyebrow { color: #fff; opacity: .9; text-transform: uppercase; letter-spacing: .06em; font-size: 12px; font-weight: 600; margin-bottom: 8px; }
  .bubble.urgent .call { display: inline-flex; align-items: center; gap: 10px; margin-top: 14px; padding: 5px 5px 5px 18px; border-radius: 999px; background: #fff; color: var(--bad-ink); font-weight: 600; font-size: 15px; }
  .bubble.urgent .call:hover { text-decoration: none; }
  .bubble.urgent .call span { width: 34px; height: 34px; border-radius: 50%; background: var(--bad-ink); color: #fff; display: grid; place-items: center; }
  .status { align-self: flex-start; display: flex; align-items: center; gap: 10px; padding: 10px 18px 10px 12px; border-radius: 999px; background: var(--card-soft); font-size: 14px; color: var(--ink-2); }
  .status .txt { animation: ayufade .3s ease; }
  .status .secs { font-size: 12px; color: var(--faint); font-variant-numeric: tabular-nums; }
  .welcome { display: flex; flex-direction: column; gap: 16px; padding-top: 6vh; }
  .welcome h1 { font-size: 40px; }
  .suggestions { display: flex; flex-wrap: wrap; gap: 8px; }
  .suggestions button { border: 0; background: var(--card); color: var(--ink); border-radius: 999px; padding: 9px 16px; cursor: pointer; font: inherit; font-size: 14px; box-shadow: var(--sh-card); }
  .suggestions button:hover { background: var(--brand-soft); }
  .composer-wrap { position: sticky; bottom: 0; padding: 10px 8px 6px; }
  .composer { max-width: 680px; margin: 0 auto; display: flex; align-items: flex-end; gap: 12px; padding: 7px 7px 7px 24px; border-radius: 999px; background: var(--card); box-shadow: var(--sh-composer); }
  .composer.tall { border-radius: 28px; }
  .composer textarea { flex: 1; resize: none; border: 0; background: none; padding: 11px 0; font: inherit; font-size: 15px; line-height: 1.45; max-height: 140px; color: var(--ink); }
  .composer textarea:focus { outline: none; }
  .composer .send { width: 44px; height: 44px; border-radius: 50%; background: var(--ink); color: var(--on-ink); border: 0; display: grid; place-items: center; cursor: pointer; flex: none; font-size: 18px; }
  .composer .send .sq { width: 12px; height: 12px; border-radius: 3px; background: var(--on-ink); }
  .disclaimer { text-align: center; font-size: 12px; color: var(--muted); margin-top: 10px; }
  .disclaimer a { color: inherit; text-decoration: underline; }
  .keycard { max-width: 460px; margin: 10vh auto 0; background: var(--card); border-radius: 28px; padding: 28px; box-shadow: var(--sh-card); display: flex; flex-direction: column; gap: 12px; }
  .keycard h2 { margin: 0; font-size: 24px; }
  #setup:not([hidden]) ~ * { display: none !important; }
  @media (max-width: 820px) { .agent { grid-template-columns: minmax(0, 1fr); } .agent-side { order: 2; } .answer-head { font-size: 26px; } }
`;

const SCRIPT = String.raw`
const $ = (s) => document.querySelector(s);
const messages = $("#messages");
let conversationId = new URLSearchParams(location.search).get("c");
let busy = false;

function esc(t) { return String(t ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]); }

// Minimal markdown: headings, bold, italics, code, links, lists, paragraphs.
function md(text) {
  const lines = esc(text).split("\n");
  let html = "", list = false, para = [];
  const inline = (s) => s
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\x60([^\x60]+)\x60/g, "<code>$1</code>");
  const flush = () => { if (para.length) { html += "<p>" + inline(para.join("<br>")) + "</p>"; para = []; } };
  for (const line of lines) {
    const item = /^\s*(?:[-*•]|\d+\.)\s+(.*)$/.exec(line);
    const head = /^(#{1,4})\s+(.*)$/.exec(line);
    if (item) { flush(); if (!list) { html += "<ul>"; list = true; } html += "<li>" + inline(item[1]) + "</li>"; continue; }
    if (list) { html += "</ul>"; list = false; }
    if (head) { flush(); html += "<h4>" + inline(head[2]) + "</h4>"; continue; }
    if (!line.trim()) { flush(); continue; }
    para.push(line);
  }
  flush(); if (list) html += "</ul>";
  return html;
}

const TOOL_LABEL = {
  search_lab_tests: "Lab test search", get_lab_results: "Lab results", get_latest_lab: "Latest lab result", list_flagged_labs: "Flagged lab results",
  get_vitals: "Vital signs", get_latest_vital: "Latest vital sign", search_conditions: "Diagnoses", list_conditions: "Problem list",
  search_medications: "Prescriptions", list_prescriptions: "Prescriptions", list_medication_statements: "Reported medications",
  list_allergies: "Allergies", list_immunizations: "Vaccines", list_procedures: "Procedures", list_encounters: "Visits",
  list_reports: "Reports", get_report: "Report", search_notes: "Clinical notes", get_note_excerpt: "Clinical note",
  get_family_history: "Family history", get_other_records: "Other records", get_sleep_nights: "Sleep", get_sleep_sessions: "Sleep sessions",
  get_recovery_daily: "Readiness / recovery", list_workouts: "Workouts", get_metric_daily: "Daily wearable values",
  get_metric_latest: "Latest wearable value", get_samples: "Wearable samples", list_available_metrics: "Wearable metrics",
  get_data_freshness: "Data sources and sync status", get_profile: "Profile", get_data_inventory: "Data inventory"
};

// Each data source consulted is a chip that opens to the slice it covered.
function sourcesHtml(citations) {
  if (!citations) return "";
  const data = citations.data || [], web = citations.web || [];
  const chips = data.map((d) => {
    const s = d.searched || {};
    const label = TOOL_LABEL[d.tool] || (d.tool === "analysis" ? "Analysis" : d.tool);
    const detail = [s.date_range, s.sources && s.sources.length ? s.sources.join("; ") : "", d.rows != null ? d.rows + " rows" : ""].filter(Boolean).join(" · ");
    return '<details class="src-chip"><summary>' + esc(label) + (d.rows != null ? " · " + d.rows : "") + '</summary><div class="detail">' + esc(detail || "From your data on this Mac") + "</div></details>";
  }).concat(web.map((w) => {
    let host = w.url; try { host = new URL(w.url).hostname.replace(/^www\./, ""); } catch {}
    return '<details class="src-chip"><summary>' + esc(host) + '</summary><div class="detail"><a href="' + esc(w.url) + '" target="_blank" rel="noopener noreferrer">' + esc(w.title || w.url) + "</a><br>Accessed " + esc(w.accessed) + "</div></details>";
  }));
  return chips.join("");
}

function calcHtml(calc) {
  if (!calc || !calc.code) return "";
  const q = (calc.code.queries || []).map((x) => "-- " + x.name + "\n" + x.sql).join("\n\n");
  return '<details class="calc"><summary>How it was calculated</summary>' +
    (calc.plan ? "<p>" + esc(calc.plan.restated_question || "") + " · " + esc((calc.plan.time_window || {}).label || "") + " · method: " + esc(calc.plan.method || "") + "</p>" : "") +
    "<pre>" + esc(q) + "</pre>" + (calc.code.python ? "<pre>" + esc(calc.code.python) + "</pre>" : "") + "</details>";
}

function feedbackHtml(turnId) {
  const wrap = document.createElement("span"); wrap.className = "fb";
  for (const [rating, label, title] of [["up", "👍", "Helpful"], ["down", "👎", "Not helpful"]]) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.title = title; b.setAttribute("aria-label", title);
    b.onclick = async () => {
      wrap.querySelectorAll("button").forEach((x) => x.classList.remove("chosen")); b.classList.add("chosen");
      await fetch("/api/agent/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn_id: turnId, rating }) });
    };
    wrap.appendChild(b);
  }
  return wrap;
}

// Emergency number by the Mac's time zone (the urgent text itself also says it).
function emergencyNumber() {
  const z = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  if (/^America\//.test(z)) return "911";
  if (/^Australia\//.test(z)) return "000";
  if (/^Asia\/(Kolkata|Calcutta)/.test(z)) return "112";
  return "112";
}

function addUser(text) {
  const el = document.createElement("div"); el.className = "msg user"; el.textContent = text; messages.appendChild(el); scroll();
}

let lastQuestion = "";
function addBot(text, opts = {}) {
  const el = document.createElement("div");
  if (opts.kind === "urgent") {
    const n = emergencyNumber();
    el.className = "bubble urgent"; el.setAttribute("role", "alert");
    el.innerHTML = '<div class="eyebrow">Please get help now</div>' + md(text) + '<a class="call" href="tel:' + n + '">Call ' + n + "<span>→</span></a>";
  } else if (opts.kind === "error") {
    el.className = "bubble error"; el.setAttribute("role", "alert");
    el.innerHTML = md(text);
    if (lastQuestion) {
      const again = document.createElement("button"); again.className = "action light"; again.type = "button"; again.style.marginTop = "12px";
      again.innerHTML = 'Try again<span class="go">↻</span>'; again.onclick = () => { el.remove(); ask(lastQuestion); };
      el.appendChild(again);
    }
  } else if (opts.kind === "clarify") {
    // A list in the question becomes tappable options.
    el.className = "bubble";
    const html = md(text);
    const tmp = document.createElement("div"); tmp.innerHTML = html;
    const items = [...tmp.querySelectorAll("li")].map((li) => li.textContent.trim()).filter(Boolean);
    tmp.querySelectorAll("ul").forEach((u) => u.remove());
    el.innerHTML = tmp.innerHTML + (items.length ? '<div class="opts">' + items.map((t) => "<button type='button'>" + esc(t) + "</button>").join("") + "</div>" : "");
    el.querySelectorAll(".opts button").forEach((b) => b.onclick = () => ask(b.textContent));
    if (opts.turnId) el.appendChild(feedbackHtml(opts.turnId));
  } else {
    // The first short paragraph becomes the headline; the rest is body text.
    el.className = "answer";
    const tmp = document.createElement("div"); tmp.innerHTML = md(text);
    const first = tmp.firstElementChild;
    let head = "";
    if (first && first.tagName === "P" && first.textContent.length <= 140) { head = '<p class="answer-head">' + first.innerHTML + "</p>"; first.remove(); }
    el.innerHTML = head + (tmp.innerHTML.trim() ? '<div class="answer-body">' + tmp.innerHTML + "</div>" : "");
    const meta = document.createElement("div"); meta.className = "answer-meta";
    meta.innerHTML = sourcesHtml(opts.citations) + calcHtml(opts.calculation);
    if (opts.turnId) meta.appendChild(feedbackHtml(opts.turnId));
    if (meta.childNodes.length) el.appendChild(meta);
  }
  messages.appendChild(el); scroll(); return el;
}
function scroll() { window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }); }

function setBusy(on) {
  busy = on; $("#send").hidden = on; $("#stop").hidden = !on; $("#input").disabled = on;
  if (!on) $("#input").focus();
}

// The live status pill: spinner, the latest status text, seconds elapsed.
function statusPill() {
  const el = document.createElement("div"); el.className = "status"; el.setAttribute("role", "status");
  el.innerHTML = '<span class="spinner"></span><span class="txt">Sending…</span><span class="secs">0s</span>';
  const t0 = Date.now();
  const timer = setInterval(() => { el.querySelector(".secs").textContent = Math.round((Date.now() - t0) / 1000) + "s"; }, 1000);
  return {
    el,
    set(text) { const old = el.querySelector(".txt"); const t = document.createElement("span"); t.className = "txt"; t.textContent = text; old.replaceWith(t); },
    remove() { clearInterval(timer); el.remove(); }
  };
}

async function ask(text) {
  if (busy || !text.trim()) return;
  lastQuestion = text;
  $("#welcome")?.remove();
  addUser(text); $("#input").value = ""; grow();
  const status = statusPill(); messages.appendChild(status.el); scroll();
  setBusy(true);
  try {
    const res = await fetch("/api/agent/turn", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversation_id: conversationId, message: text }) });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "The assistant isn't available."); }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = chunk.split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue;
        const ev = JSON.parse(data.slice(6));
        if (ev.conversation_id && ev.conversation_id !== conversationId) { conversationId = ev.conversation_id; history.replaceState(null, "", "/agent?c=" + conversationId); }
        if (ev.type === "status") status.set(ev.text);
        else if (ev.type === "answer") { status.remove(); addBot(ev.text, { citations: ev.citations, calculation: ev.calculation, turnId: ev.turn_id, kind: ev.lane === "urgent" ? "urgent" : "" }); }
        else if (ev.type === "clarify") { status.remove(); addBot(ev.text, { turnId: ev.turn_id, kind: "clarify" }); }
        else if (ev.type === "error") { status.remove(); addBot(ev.message, { kind: "error" }); }
      }
    }
  } catch (e) {
    addBot(e.message || "Something went wrong.", { kind: "error" });
  } finally {
    status.remove(); setBusy(false); loadConversations();
  }
}

// The composer grows up to about three lines, then scrolls.
function grow() {
  const t = $("#input"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 140) + "px";
  $("#form").classList.toggle("tall", t.scrollHeight > 52);
}

async function loadConversations() {
  const res = await fetch("/api/agent/conversations"); if (!res.ok) return;
  const { conversations } = await res.json();
  const list = $("#conversations"); list.innerHTML = conversations.length ? "" : '<li class="conv-empty">Your questions will appear here.</li>';
  for (const c of conversations) {
    const li = document.createElement("li");
    li.innerHTML = '<a href="/agent?c=' + esc(c.id) + '"' + (c.id === conversationId ? ' class="active" aria-current="page"' : "") + ' title="' + esc(c.title) + '">' + esc(c.title || "Conversation") + '</a><button type="button" title="Delete" aria-label="Delete conversation">✕</button>';
    li.querySelector("button").onclick = async () => {
      if (!confirm("Delete this conversation and its logs?")) return;
      await fetch("/api/agent/conversations/" + c.id, { method: "DELETE" });
      if (c.id === conversationId) location.href = "/agent"; else loadConversations();
    };
    list.appendChild(li);
  }
}

async function loadConversation() {
  if (!conversationId) return;
  const res = await fetch("/api/agent/conversations/" + conversationId); if (!res.ok) return;
  const { turns } = await res.json();
  if (turns.length) $("#welcome")?.remove();
  for (const t of turns) {
    if (t.role === "user") addUser(t.text);
    else addBot(t.text, { citations: t.citations, calculation: t.calculation, turnId: t.id, kind: t.status === "urgent" ? "urgent" : t.status === "failed" ? "error" : t.status === "clarifying" ? "clarify" : "" });
  }
}

async function loadSettings() {
  const res = await fetch("/api/agent/settings");
  const s = await res.json();
  if (!res.ok) { $("#setup").hidden = false; $("#setup-text").textContent = s.error || "The assistant isn't available."; return; }
  $("#key-status").textContent = s.keys.openai ? "Saved (" + s.keys.openai + ")" : "Not set";
  $("#setup").hidden = Boolean(s.keys.openai || s.models.fast.provider !== "openai");
  $("#model-fast").value = s.models.fast.model; $("#model-strong").value = s.models.strong.model;
  $("#tz").value = s.timezone.source === "user" ? s.timezone.value : "";
  $("#tz").placeholder = "Follow this Mac (" + s.timezone.system + ")";
  $("#cost").value = s.cost_cap_usd;
}

async function saveSettings(extra = {}) {
  const body = { models: { fast: { provider: "openai", model: $("#model-fast").value.trim() }, strong: { provider: "openai", model: $("#model-strong").value.trim() } },
                 timezone: $("#tz").value.trim() || null, cost_cap_usd: Number($("#cost").value) || 0.5, ...extra };
  const res = await fetch("/api/agent/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json();
  $("#settings-msg").textContent = res.ok ? "Saved." : out.error;
  if (res.ok) loadSettings();
}

async function loadModels() {
  const res = await fetch("/api/agent/models"); const out = await res.json();
  $("#models-list").innerHTML = res.ok ? out.models.map((m) => "<option value='" + esc(m) + "'>").join("") : "";
  $("#settings-msg").textContent = res.ok ? out.models.length + " models available to your key." : out.error;
}

async function loadMemory() {
  const res = await fetch("/api/agent/memory"); if (!res.ok) return;
  const { facts } = await res.json();
  $("#facts").innerHTML = facts.length ? "" : '<p class="fine">Nothing remembered yet.</p>';
  for (const f of facts) {
    const row = document.createElement("div"); row.className = "fact";
    row.innerHTML = "<span>" + esc(f.fact_text) + ' <span class="fine">(' + esc(f.category.replace("_", " ")) + ')</span></span><button class="btn secondary">Delete</button>';
    row.querySelector("button").onclick = async () => { await fetch("/api/agent/memory/" + f.id, { method: "DELETE" }); loadMemory(); };
    $("#facts").appendChild(row);
  }
}

$("#form").onsubmit = (e) => { e.preventDefault(); ask($("#input").value); };
$("#input").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask($("#input").value); } };
$("#input").oninput = grow;
$("#stop").onclick = () => conversationId && fetch("/api/agent/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversation_id: conversationId }) });
$("#new").onclick = () => { location.href = "/agent"; };
document.querySelectorAll(".suggestions button").forEach((b) => b.onclick = () => ask(b.textContent));
$("#save-key").onclick = () => saveSettings({ openai_api_key: $("#key").value.trim() }).then(() => { $("#key").value = ""; });
$("#setup-save").onclick = () => saveSettings({ openai_api_key: $("#setup-key").value.trim() }).then(() => { $("#setup-key").value = ""; });
$("#save-settings").onclick = () => saveSettings();
$("#list-models").onclick = (e) => { e.preventDefault(); loadModels(); };
$("#settings-toggle").addEventListener("toggle", (e) => { if (e.target.open) loadMemory(); });
$("#forget-all").onclick = async () => { if (confirm("Forget everything the assistant remembered about you?")) { await fetch("/api/agent/memory", { method: "DELETE" }); loadMemory(); } };

loadSettings(); loadConversations(); loadConversation(); $("#input").focus();
`;

export function agentPage(): string {
  const body = `
    <style>${STYLE}</style>
    <div class="agent">
      <aside class="agent-side">
        <button class="black-pill" id="new" type="button"><span class="plus">+</span>New question</button>
        <div class="conv-card"><ul class="conv-list" id="conversations" aria-label="Past questions"></ul></div>
        <a class="action light" href="/query" style="align-self:flex-start">Quick query: numbers as a table<span class="go">→</span></a>
        <div class="side-foot">
          <details class="settings" id="settings-toggle">
            <summary>Settings</summary>
            <label>OpenAI API key · <span id="key-status"></span></label>
            <div class="row"><input id="key" type="password" placeholder="sk-..." autocomplete="off"><button class="btn secondary" id="save-key" type="button">Save</button></div>
            <label>Fast model (routing, lookups)</label><input id="model-fast" list="models-list">
            <label>Strong model (analysis, explanations)</label><input id="model-strong" list="models-list">
            <datalist id="models-list"></datalist>
            <p class="fine"><a href="#" id="list-models">List models my key can use</a></p>
            <label>Time zone</label><input id="tz" placeholder="Follow this Mac">
            <label>Cost limit per answer (US$)</label><input id="cost" type="number" step="0.05" min="0.05" max="20">
            <p style="margin-top:12px"><button class="btn" id="save-settings" type="button">Save settings</button></p>
            <p class="fine" id="settings-msg"></p>
            <label>What the assistant remembers about you</label>
            <div id="facts"></div>
            <p><button class="btn secondary" id="forget-all" type="button">Forget everything</button></p>
          </details>
          <p class="privacy">Only the data needed to answer is shared with your AI provider. Never your name or IDs. <a href="#whats-shared" onclick="document.getElementById('whats-shared').open = true">What's shared</a></p>
          <details class="privacy" id="whats-shared"><summary style="font-size:12.5px">What's shared, in full</summary>
            <p style="margin:6px 0 0">Your data stays in the database on this Mac. To answer, the question and the relevant parts of your data (never your name, birth date or ID numbers) are sent to OpenAI. Names and IDs are replaced before anything leaves the Mac. In an emergency, contact your local emergency services.</p>
          </details>
        </div>
      </aside>

      <section class="chat">
        <div class="keycard" id="setup" hidden>
          <h2>Add your AI key to start</h2>
          <p id="setup-text" class="meta" style="margin:0">It's stored in this Mac's Keychain and only sent to OpenAI.</p>
          <input id="setup-key" type="password" placeholder="sk-..." autocomplete="off">
          <button class="action" id="setup-save" type="button" style="align-self:flex-start">Save<span class="go">✓</span></button>
        </div>
        <div class="messages" id="messages" aria-live="polite">
          <div id="welcome" class="welcome">
            <h1>Ask about your health</h1>
            <p class="lede" style="margin:0">Questions about your hospital records, lab results and wearable data. Answers cite the data they used.</p>
            <div class="suggestions">
              <button type="button">What was my last LDL?</button>
              <button type="button">How did I sleep last night?</button>
              <button type="button">Do short nights lower my HRV the next day?</button>
              <button type="button">Has my resting heart rate gone up over the last 3 months?</button>
              <button type="button">What medications am I prescribed?</button>
              <button type="button">When did my devices last sync?</button>
            </div>
          </div>
        </div>
        <div class="composer-wrap">
          <form class="composer" id="form">
            <textarea id="input" rows="1" placeholder="Ask about your health" aria-label="Ask about your health (Enter to send, Shift+Enter for a new line)"></textarea>
            <button class="send" id="send" type="submit" aria-label="Send">↑</button>
            <button class="send" id="stop" type="button" hidden aria-label="Stop"><span class="sq"></span></button>
          </form>
          <p class="disclaimer">Information, not medical advice</p>
        </div>
      </section>
    </div>`;
  return layout("Ask · AyuOS", body, SCRIPT, "/agent");
}
