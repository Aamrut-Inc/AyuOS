import type { SQL } from "bun";
import { agentRuntime } from "../../agent/index";
import { escapeHtml as e, layout } from "../pages";
import { askMedicines, type AskResult, type SourceItem } from "./ask";
import { loadedSources } from "./interactions";
import { medicineList, type Medicine } from "./list";
import { displayName } from "./names";
import { addTrial, deleteTrial, listTrials, parseTrialForm, WORKED, type Trial } from "./trials";

// /medicines: check a medicine against everything the person takes, their
// medicine list, and the trial log.

const STYLE = `
  .med-sev { display:inline-block; font-size:12px; font-weight:600; padding:2px 8px; border-radius:999px; border:1px solid currentColor; margin-right:6px; }
  .med-sev.Severe { color:#b42318; } .med-sev.Moderate { color:#b54708; } .med-sev.Mild { color:#475467; } .med-sev.Unknown, .med-sev.shared { color:#3e4784; }
  .med-fact { padding:14px 0; border-top:1px solid rgba(0,0,0,.07); }
  .med-fact:first-child { border-top:0; }
  .med-fact h4 { margin:0 0 6px; font-size:15px; }
  .med-fact p { margin:6px 0; }
  .med-src { font-size:12.5px; color:var(--muted, #667085); }
  .med-src blockquote { margin:6px 0 0; padding-left:10px; border-left:2px solid rgba(0,0,0,.12); }
  .med-list { width:100%; border-collapse:collapse; font-size:14px; }
  .med-list th, .med-list td { text-align:left; padding:8px 6px; border-top:1px solid rgba(0,0,0,.07); vertical-align:top; }
  .med-list th { font-weight:600; color:var(--muted, #667085); font-size:12.5px; border-top:0; }
  .med-form { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px 14px; align-items:end; }
  .med-form .wide { grid-column:1 / -1; }
  .med-form textarea { min-height:60px; }
  .med-warn { background:rgba(180,35,24,.06); border:1px solid rgba(180,35,24,.25); border-radius:14px; padding:12px 14px; margin:10px 0; }
  .med-muted { color:var(--muted, #667085); font-size:13.5px; }
  .med-cite { display:inline-block; min-width:16px; padding:0 4px; margin-left:3px; font-size:11px; line-height:16px; text-align:center; border-radius:6px; background:rgba(62,71,132,.1); color:#3e4784; text-decoration:none; vertical-align:super; }
  .med-summary { font-size:16px; }
  .med-examples { display:flex; flex-wrap:wrap; gap:6px 14px; font-size:13px; }
  .med-scroll { overflow-x:auto; }
  .med-compare td, .med-compare th { min-width:140px; }
  .med-compare tbody th { color:inherit; font-size:13.5px; border-top:1px solid rgba(0,0,0,.07); }
  .med-sources { font-size:13px; padding-left:22px; } .med-sources li { margin:3px 0; }
  .med-checking { display:none; } form.busy .med-checking { display:inline; } form.busy button { opacity:.6; pointer-events:none; }
`;

const SCRIPT = `
  document.querySelectorAll('[data-example]').forEach((b) => b.addEventListener('click', () => { const q = document.getElementById('med-q'); q.value = b.dataset.example; q.focus(); }));
  document.querySelectorAll('form[data-busy]').forEach((f) => f.addEventListener('submit', () => f.classList.add('busy')));
`;

export async function handleMedsRequest(req: Request, url: URL): Promise<Response | null> {
  if (url.pathname !== "/medicines" && !url.pathname.startsWith("/medicines/")) return null;
  let rt;
  try {
    rt = await agentRuntime();
  } catch (error) {
    return html(layout("AyuOS — Medicines", `<div class="card"><p>The database isn't ready: ${e(error instanceof Error ? error.message : String(error))}</p></div>`, "", "/medicines"), 503);
  }
  const sql = rt.db.main;

  if (url.pathname === "/medicines/trial" && req.method === "POST") {
    const parsed = parseTrialForm(await req.formData());
    if (!parsed.ok) return html(await medicinesPage(sql, { trialError: parsed.error }), 400);
    await addTrial(sql, parsed.trial);
    return Response.redirect(`${url.origin}/medicines#trials`, 303);
  }
  const del = url.pathname.match(/^\/medicines\/trial\/(\d+)\/delete$/);
  if (del && req.method === "POST") {
    await deleteTrial(sql, Number(del[1]));
    return Response.redirect(`${url.origin}/medicines#trials`, 303);
  }
  if (url.pathname === "/medicines" && req.method === "POST") {
    const form = await req.formData();
    const question = String(form.get("question") ?? "").trim().slice(0, 4000);
    if (!question) return html(await medicinesPage(sql, { checkError: "Type a question about a medicine." }), 400);
    const models = await rt.models();
    const model = { ...models.strong, effort: "medium" as const };
    let answer: AskResult;
    try {
      answer = await askMedicines({ sql, guard: rt.guard, adapter: rt.adapter(model.provider), model, signal: req.signal }, { question });
    } catch (error) {
      return html(await medicinesPage(sql, { checkError: error instanceof Error ? error.message : String(error), question }));
    }
    return html(await medicinesPage(sql, { answer, question }));
  }
  if (url.pathname === "/medicines" && req.method === "GET") return html(await medicinesPage(sql, {}));
  return null;
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

interface PageState {
  answer?: AskResult;
  question?: string;
  checkError?: string;
  trialError?: string;
}

async function medicinesPage(sql: SQL, state: PageState): Promise<string> {
  let list: Medicine[] = [];
  let listError: string | null = null;
  try {
    list = await medicineList(sql);
  } catch (error) {
    listError = error instanceof Error ? error.message : String(error);
  }
  const trials = await listTrials(sql);
  const sources = await loadedSources(sql);
  const unmatched = (await sql`SELECT name, reason, seen_count FROM meds.unmatched ORDER BY last_seen DESC LIMIT 50`) as any[];
  const current = list.filter((m) => m.current);

  const body = `
    <style>${STYLE}</style>
    <div class="page-head">
      <div><span class="eyebrow">${current.length} current medicine${current.length === 1 ? "" : "s"} on record</span><h1>Medicines</h1>
      <p class="lede">Ask about any medicine: interactions with what you take, side effects, how options compare, what the studies say. AyuOS explains with sources; your doctor or pharmacist decides.</p></div>
    </div>
    <div class="grid-3">
      <div class="span-2 stack">
        ${checkCard(state, sources.length > 0)}
        ${state.answer ? answerCard(state.answer) : ""}
        ${trialsCard(trials, state.trialError)}
      </div>
      <div class="stack">
        ${listCard(list, listError)}
        ${coverageCard(sources, unmatched)}
      </div>
    </div>`;
  return layout("AyuOS — Medicines", body, SCRIPT, "/medicines");
}

const EXAMPLES = [
  "Can I take ibuprofen for back pain with my current medicines?",
  "Given my blood pressure, kidney function and liver history, compare ibuprofen, acetaminophen and topical pain relief, including interactions and precautions.",
  "How do the different statins compare on the risk of developing diabetes, by dose and duration, with absolute and relative risk? Given my metabolic risk factors, what's the trade-off? Do the same for thiazides, and what alternatives could I discuss with my cardiologist?",
  "I took Zepbound 2.5 mg for four weeks, then 5 mg for four weeks, and had significant fatigue for several days after each injection. It went away after I stopped. What could explain this, could my other medicines or metabolic conditions contribute, and would Ozempic be reasonable to discuss? Compare the two."
];

function checkCard(state: PageState, ready: boolean): string {
  return `
    <section class="card">
      <div class="card-label"><span>Ask about your medicines</span></div>
      ${ready ? "" : `<p class="med-warn">No interaction data is loaded yet. Run <span class="mono">bun run cli/load-meds-sources.ts</span>.</p>`}
      <form method="post" action="/medicines" class="med-form" data-busy>
        <label class="field wide">Your question<textarea name="question" id="med-q" required maxlength="4000" rows="4" placeholder="e.g. Can I take ibuprofen with my current medicines?">${e(state.question ?? "")}</textarea></label>
        <div class="wide med-examples">${EXAMPLES.map((x) => `<button type="button" class="textbtn" data-example="${e(x)}">${e(x.length > 70 ? x.slice(0, 68) + "…" : x)}</button>`).join("")}</div>
        <div class="wide"><button class="btn" type="submit">Ask</button> <span class="med-checking med-muted">Reading labels, studies and your record… this can take 1–2 minutes.</span></div>
      </form>
      ${state.checkError ? `<p class="med-warn">${e(state.checkError)}</p>` : ""}
    </section>`;
}

function sevBadge(severity: string | null): string {
  return severity ? `<span class="med-sev ${e(severity)}">${e(severity)}</span>` : `<span class="med-sev shared">Shared effect</span>`;
}

function answerCard(a: AskResult): string {
  if (!a.ok) return `<section class="card"><p class="med-warn">${e(a.error ?? "Something went wrong.")}</p></section>`;
  const ans = a.answer;
  const byId = new Map(a.sources.map((s) => [s.id, s]));
  const order: string[] = [];
  const cite = (ids: string[]) => ids.filter((id) => byId.has(id)).map((id) => {
    if (!order.includes(id)) order.push(id);
    const n = order.indexOf(id) + 1;
    return `<a class="med-cite" href="#src-${n}" title="${e(byId.get(id)!.title)}">${n}</a>`;
  }).join("");

  const severe = a.facts.filter((f) => f.kind === "interaction" && f.severity === "Severe");
  const sections = (ans?.sections ?? []).map((s) => `<h3>${e(s.heading)}</h3>${s.paragraphs.map((p) => `<p>${e(p.text)}${cite(p.cites)}</p>`).join("")}`).join("");
  const table = ans?.comparison && ans.comparison.columns.length ? `
    <h3>${e(ans.comparison.title)}</h3>
    <div class="med-scroll"><table class="med-list med-compare"><thead><tr><th></th>${ans.comparison.columns.map((c) => `<th>${e(c)}</th>`).join("")}</tr></thead>
    <tbody>${ans.comparison.rows.map((r) => `<tr><th>${e(r.label)}</th>${r.cells.map((c) => `<td>${e(c.text)}${cite(c.cites)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";

  const facts = a.facts.map((f) => {
    const d = f.detail as any;
    if (f.kind === "interaction") {
      const src = d.source === "bnf" ? `BNF${d.page ? `, p. ${d.page}` : ""}` : "DDInter";
      return `<div class="med-fact"><h4>${sevBadge(f.severity)}${e(f.title)}${cite([f.id])}</h4><div class="med-src">${e(src)}${d.evidence ? ` · evidence: ${e(d.evidence)}` : ""}${d.shared_effect ? ` · ${e(d.shared_effect)}` : ""}${d.prescriber_action ? `<div>Advice to prescribers: ${e(d.prescriber_action)}</div>` : ""}${d.wording ? `<blockquote>${e(d.wording)}</blockquote>` : ""}</div></div>`;
    }
    if (f.kind === "caution") return `<div class="med-fact"><h4>${e(displayName(f.title))}${cite([f.id])}</h4><div class="med-src">${e(d.statement)}</div></div>`;
    return `<div class="med-fact"><h4>${e(f.title)}${cite([f.id])}</h4><div class="med-src">${d.reactions ? `Reactions recorded: ${e(d.reactions)}` : ""}</div></div>`;
  }).join("");

  const questions = ans?.questions.length ? `<h3>Questions to ask your doctor or pharmacist</h3><ul>${ans.questions.map((q) => `<li>${e(q)}</li>`).join("")}</ul>` : "";
  const gaps = ans?.gaps.length ? `<h3>What these sources couldn't answer</h3><ul class="med-muted">${ans.gaps.map((g) => `<li>${e(g)}</li>`).join("")}</ul>` : "";
  const sourceList = order.map((id, i) => sourceLine(byId.get(id)!, i + 1)).join("");
  const meds = a.medicines.filter((m) => m.ingredients.length).map((m) => displayName(m.name)).join(", ");

  return `
    <section class="card">
      <div class="card-label"><span>${meds ? e(meds) : "Answer"}</span><span>${(a.ms / 1000).toFixed(0)} s</span></div>
      ${severe.length ? `<div class="med-warn"><strong>Severe interaction${severe.length > 1 ? "s" : ""}:</strong> ${severe.map((f) => e(f.title)).join("; ")}. Talk to your doctor or pharmacist before combining these.</div>` : ""}
      ${ans?.summary ? `<p class="med-summary">${e(ans.summary)}</p>` : `<p class="med-warn">The answer couldn't be written. The facts found are below.</p>`}
      ${sections}
      ${table}
      ${facts ? `<h3>Interactions and cautions found by AyuOS</h3>${facts}` : a.checkedAgainst.length ? `<p class="med-muted">No interactions found with your current medicines (${a.checkedAgainst.map((m) => e(m)).join(", ")}) in ${a.dataSources.map((s) => e(s.title)).join(" and ")}. That doesn't prove a combination is safe.</p>` : `<p class="med-muted">No current medicines on record, so no interaction check was possible.</p>`}
      ${questions}
      ${gaps}
      ${a.noData.length ? `<p class="med-muted">No interaction data for ${a.noData.map((n) => e(displayName(n))).join(", ")} in the interaction sources (it may be newer than them).</p>` : ""}
      ${a.warnings.length ? `<p class="med-muted">${a.warnings.map((w) => e(w)).join(" ")}</p>` : ""}
      <p><strong>Discuss this with your doctor or pharmacist.</strong></p>
      ${sourceList ? `<h3>Sources</h3><ol class="med-sources">${sourceList}</ol>` : ""}
      ${a.checkIssues.length ? `<details class="med-muted"><summary>Answer checks (${a.checkIssues.length})</summary><ul>${a.checkIssues.map((i) => `<li>${e(i)}</li>`).join("")}</ul></details>` : ""}
    </section>`;
}

function sourceLine(s: SourceItem, n: number): string {
  const label = s.url ? `<a href="${e(s.url)}" target="_blank" rel="noopener">${e(s.title)}</a>` : e(s.title);
  const kind = { paper: String((s.data as any).type ?? "Study"), label: "FDA label", interaction: "Interaction", caution: "Your results", allergy: "Allergy", record: "Your record", trial: "Your note", medicine: "Your medicines" }[s.type];
  return `<li id="src-${n}" value="${n}"><span class="med-muted">${e(kind)} · </span>${label}</li>`;
}

function listCard(list: Medicine[], error: string | null): string {
  const origin = { prescription: "Prescribed", reported: "Reported", trial_log: "Trial log" } as const;
  const rows = list.map((m) => `
    <tr><td>${e(m.name)}${m.dose ? `<div class="med-muted">${e(m.dose)}</div>` : ""}</td>
      <td>${m.matched ? e(m.ingredients.map((i) => displayName(i.name)).join(", ")) : `<span class="med-muted">not recognised</span>`}</td>
      <td>${origin[m.origin]}<div class="med-muted">${m.current ? "current" : "stopped"}</div></td></tr>`).join("");
  return `
    <section class="card tight">
      <div class="card-label"><span>Your medicines</span><span>${list.length || ""}</span></div>
      ${error ? `<p class="med-warn">${e(error)}</p>` : ""}
      ${rows ? `<table class="med-list"><thead><tr><th>Medicine</th><th>Ingredients</th><th>From</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty-line">No medicines on record yet. Hospital prescriptions appear here after a hospital import; you can also add medicines you tried below.</div>`}
    </section>`;
}

function trialsCard(trials: Trial[], error?: string): string {
  const rows = trials.map((t) => `
    <tr><td><strong>${e(t.medicine)}</strong>${t.dose ? `<div class="med-muted">${e(t.dose)}</div>` : ""}</td>
      <td>${e(t.started_on ?? "?")} → ${e(t.stopped_on ?? "now")}</td>
      <td>${t.worked ? e(t.worked) : ""}${t.side_effects ? `<div class="med-muted">Side effects: ${e(t.side_effects)}</div>` : ""}${t.notes ? `<div class="med-muted">${e(t.notes)}</div>` : ""}</td>
      <td><form method="post" action="/medicines/trial/${t.id}/delete" onsubmit="return confirm('Delete this entry?')"><button class="textbtn" type="submit">Delete</button></form></td></tr>`).join("");
  return `
    <section class="card" id="trials">
      <div class="card-label"><span>Medicines you've tried</span><span>${trials.length || ""}</span></div>
      <p class="med-muted">For medicines that aren't in your hospital records, or how one went for you. These count as current medicines until you add a stop date.</p>
      ${rows ? `<table class="med-list"><thead><tr><th>Medicine</th><th>Dates</th><th>How it went</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : ""}
      <form method="post" action="/medicines/trial" class="med-form" style="margin-top:14px">
        <label class="field">Medicine<input name="medicine" required maxlength="200" placeholder="e.g. Zepbound"></label>
        <label class="field">Dose<input name="dose" maxlength="100" placeholder="e.g. 2.5 mg weekly"></label>
        <label class="field">Started<input name="started_on" type="date"></label>
        <label class="field">Stopped<input name="stopped_on" type="date"></label>
        <label class="field">Did it work?<select name="worked"><option value="">—</option>${WORKED.map((w) => `<option value="${w}">${w}</option>`).join("")}</select></label>
        <label class="field wide">Side effects<textarea name="side_effects" maxlength="1000" placeholder="e.g. tired for the first 2 weeks"></textarea></label>
        <label class="field wide">Notes<textarea name="notes" maxlength="1000"></textarea></label>
        <div class="wide"><button class="btn secondary" type="submit">Add</button></div>
      </form>
      ${error ? `<p class="med-warn">${e(error)}</p>` : ""}
    </section>`;
}

function coverageCard(sources: { source: string; title: string; loaded_at: string }[], unmatched: any[]): string {
  const reason = { rxnorm: "not recognised by RxNorm", no_interaction_data: "no interaction data" } as Record<string, string>;
  return `
    <section class="card tight">
      <div class="card-label"><span>Sources</span></div>
      ${sources.length ? `<ul class="med-muted">${sources.map((s) => `<li>${e(s.title)}</li>`).join("")}</ul>` : `<div class="empty-line">None loaded.</div>`}
      ${unmatched.length ? `<div class="card-label" style="margin-top:12px"><span>Not covered</span><span>${unmatched.length}</span></div>
        <ul class="med-muted">${unmatched.map((u) => `<li>${e(displayName(u.name))} — ${e(reason[u.reason] ?? u.reason)}</li>`).join("")}</ul>` : ""}
    </section>`;
}
