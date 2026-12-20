import type { SQL } from "bun";
import { z } from "zod/v4";
import { providerSchema } from "../../agent/gateway/index";
import type { PrivacyGuard, RedactionEvent } from "../../agent/gateway/privacy";
import { ModelError, RetryableModelError, textOf, type Message, type ModelAdapter, type ModelChoice } from "../../agent/gateway/types";
import { interactionsBetween, loadedSources, profileIngredient, type IngredientProfile, type InteractionResult } from "./interactions";
import { findLabel, LABEL_SECTIONS, labelExcerpt, SECTION_TITLE, type Label, type LabelSection } from "./labels";
import { currentIngredients, medicineList } from "./list";
import { displayName } from "./names";
import { allergyConflicts, healthFacts, personalCautions, type Caution, type HealthFacts } from "./personal";
import { searchPubmed, type Paper } from "./pubmed";
import { recordItems } from "./record";
import { noteUnmatched, resolveMedicine, type Fetcher, type RxMatch } from "./rxnorm";
import { listTrials } from "./trials";
import { httpGet, type HttpGet } from "./web";

// Any question about medicines: "Can I take ibuprofen with my medicines?",
// "Compare ibuprofen, paracetamol and topical options for me", "How do
// statins differ on diabetes risk?", "Was my fatigue on Zepbound likely the
// drug, and how does Ozempic compare?".
//
// 1. Plan (model): which medicines the question is about (groups such as
//    "statins" expanded to their members), which label sections matter, and
//    PubMed searches if it asks about evidence.
// 2. Gather (code): interactions and personal cautions (BNF, DDInter), FDA
//    label passages, PubMed abstracts, the relevant parts of the record, the
//    person's own medicine notes. Each becomes a numbered source.
// 3. Write (model): an answer where every claim cites those sources.
// 4. Check (code): cited sources exist, every number appears in the sources it
//    cites, interaction severities match, nothing tells them what to do with a
//    medicine. One retry; then failing paragraphs are dropped.
//
// What leaves the Mac: drug names and search terms to openFDA, PubMed and
// RxNorm; the question, the gathered sources and the record items (with
// identifiers replaced) to the model.

export interface AskDeps {
  sql: SQL;
  guard: PrivacyGuard;
  adapter: ModelAdapter;
  model: ModelChoice;
  signal?: AbortSignal;
  fetcher?: Fetcher; // RxNav
  get?: HttpGet; // openFDA, PubMed
}

export interface Fact {
  id: string; // I1, C1, A1
  kind: "interaction" | "caution" | "allergy";
  title: string;
  severity: string | null;
  detail: Record<string, unknown>;
}

export interface SourceItem {
  id: string; // I1 C1 A1 L1 P1 H1 T1 M1
  type: "interaction" | "caution" | "allergy" | "label" | "paper" | "record" | "trial" | "medicine";
  title: string; // shown in the source list
  url: string | null;
  data: Record<string, unknown>; // what the model sees
}

export interface AskedMedicine {
  name: string;
  group: string | null;
  match: RxMatch | null;
  ingredients: string[];
  label: Pick<Label, "brand" | "generic" | "effective" | "url" | "route"> | null;
}

const Plan = z.object({
  medicines: z.array(z.object({
    name: z.string(),
    brand: z.string().nullable(),
    route: z.enum(["oral", "topical", "injection", "any"]),
    group: z.string().nullable()
  })),
  together: z.boolean(),
  label_sections: z.array(z.enum(LABEL_SECTIONS)),
  keywords: z.array(z.string()),
  literature: z.array(z.string()),
  not_about_medicines: z.boolean()
});
export type Plan = z.infer<typeof Plan>;

const Para = z.object({ text: z.string(), cites: z.array(z.string()) });
const Answer = z.object({
  summary: z.string(),
  medicines: z.array(z.object({ name: z.string(), plain: z.string(), cites: z.array(z.string()) })),
  key_points: z.array(Para),
  comparison: z.object({
    title: z.string(),
    columns: z.array(z.string()),
    rows: z.array(z.object({ label: z.string(), cells: z.array(Para) }))
  }).nullable(),
  questions: z.array(z.string()),
  gaps: z.array(z.string())
});
export type Answer = z.infer<typeof Answer>;

// The tag shown for each medicine. Decided by code from the sources' own
// severities and the person's results, never by the model.
export const VERDICT_LEVELS = ["serious", "caution", "minor", "none", "unknown"] as const;
export type VerdictLevel = (typeof VERDICT_LEVELS)[number];
export const VERDICT_LABEL: Record<VerdictLevel, string> = {
  serious: "Serious: talk to your doctor first",
  caution: "Caution: may need monitoring or limits",
  minor: "Minor",
  none: "No interactions found",
  unknown: "Not enough data"
};

export interface Verdict {
  medicine: string;
  level: VerdictLevel;
  reasons: { level: VerdictLevel; text: string; factId: string }[];
  note: string | null;
}

export interface AskResult {
  ok: boolean;
  question: string;
  error?: string;
  plan: Plan | null;
  medicines: AskedMedicine[];
  verdicts: Verdict[];
  facts: Fact[];
  sources: SourceItem[];
  answer: Answer | null;
  checkIssues: string[];
  warnings: string[]; // sources that couldn't be reached, medicines not recognised
  noData: string[];
  checkedAgainst: string[];
  dataSources: { source: string; title: string }[];
  ms: number;
}

const MAX_MEDICINES = 8;
const MAX_QUERIES = 3;
const PAPERS_PER_QUERY = 4;
const LABEL_BUDGET = 48_000; // characters of label text across all medicines

// ---------------------------------------------------------------- plan

const PLAN_SYSTEM = `You plan how to answer a person's question about medicines. You don't answer it.

You get the question, the medicines they currently take, and medicines they noted trying.

Return:
- medicines: every medicine the question asks about, compares, or names as an option. Use generic names (with brand if they named one). Expand groups into their commonly used members and set group: "statins" → atorvastatin, rosuvastatin, simvastatin, pravastatin, pitavastatin; "thiazides" → hydrochlorothiazide, chlorthalidone, indapamide; "topical pain relief" → diclofenac (route topical), lidocaine (route topical); "GLP-1 medicines" → semaglutide, tirzepatide, liraglutide. At most ${MAX_MEDICINES}. Leave out their current medicines unless the question is specifically about one (they are checked automatically).
- route: topical/injection/oral when it matters (topical vs oral diclofenac), else any.
- together: true only if the question asks about taking the named medicines with each other (not just with their current ones).
- label_sections: which FDA label sections the answer needs: mechanism (how it works), side_effects, warnings, interactions, kidney_liver, efficacy (trial results), dosing. Side effects and warnings for most questions; mechanism and efficacy when comparing medicines.
- keywords: up to 8 words to find relevant label passages (symptoms, conditions, lab tests in the question), e.g. ["fatigue", "diabetes", "glucose", "kidney"].
- literature: up to ${MAX_QUERIES} PubMed search queries, only if the question asks about evidence, studies, risk sizes, causes, or how medicines compare. Short keyword queries, e.g. "statin new-onset diabetes meta-analysis", "tirzepatide versus semaglutide". Empty for simple "can I take X" questions.
- not_about_medicines: true if the question isn't about medicines at all.
Reply with JSON only.`;

async function plan(deps: AskDeps, question: string, current: string[], tried: string[]): Promise<Plan> {
  const input = { question, current_medicines: current, medicines_tried: tried };
  const out = await callJson(deps, PLAN_SYSTEM, [{ role: "user", content: JSON.stringify(input) }], Plan, "meds_plan", "low", 2000);
  return {
    ...out,
    medicines: out.medicines.slice(0, MAX_MEDICINES),
    literature: out.literature.slice(0, MAX_QUERIES),
    keywords: out.keywords.slice(0, 8),
    label_sections: out.label_sections.length ? [...new Set(out.label_sections)] : ["side_effects", "warnings"]
  };
}

// ---------------------------------------------------------------- ask

export async function askMedicines(deps: AskDeps, input: { question: string }): Promise<AskResult> {
  const started = performance.now();
  const question = input.question.trim();
  const get = deps.get ?? httpGet;
  const dataSources = (await loadedSources(deps.sql)).map((s) => ({ source: s.source, title: s.title }));
  const base: AskResult = {
    ok: false, question, plan: null, medicines: [], verdicts: [], facts: [], sources: [], answer: null, checkIssues: [], warnings: [],
    noData: [], checkedAgainst: [], dataSources, ms: 0
  };

  const list = await medicineList(deps.sql, deps.fetcher).catch(() => []);
  const trials = await listTrials(deps.sql);
  const currentMeds = list.filter((m) => m.current);
  const p = await plan(deps, question, currentMeds.map((m) => m.name), trials.map((t) => t.medicine));
  if (p.not_about_medicines) return { ...base, plan: p, error: "This doesn't look like a question about medicines. Try the Ask page for other questions.", ms: elapsed(started) };

  const warnings: string[] = [];
  const noData: string[] = [];

  const currentNow = new Set(currentIngredients(list).map((c) => c.ingredient));
  // Medicines asked about -> ingredients.
  const medicines: (AskedMedicine & { brand: string | null; route: Plan["medicines"][number]["route"] })[] = [];
  for (const m of p.medicines) {
    let match: RxMatch | null = null;
    try {
      match = await resolveMedicine(deps.sql, m.brand ?? m.name, null, deps.fetcher);
      if (match.status !== "matched" && m.brand) match = await resolveMedicine(deps.sql, m.name, null, deps.fetcher);
    } catch (error) {
      warnings.push(`Couldn't reach RxNorm to identify ${m.name}: ${message(error)}`);
    }
    const ingredients = match?.status === "matched" ? match.ingredients.map((i) => i.name) : [];
    if (match && !ingredients.length) warnings.push(`"${m.brand ?? m.name}" wasn't recognised as a medicine.`);
    // Their current medicines are checked against anyway; listed again they'd get a misleading tag.
    if (ingredients.length && ingredients.every((i) => currentNow.has(i))) continue;
    if (!medicines.some((x) => x.ingredients.join() === ingredients.join() && x.route === m.route && ingredients.length)) {
      medicines.push({ name: m.brand ?? m.name, brand: m.brand, route: m.route, group: m.group, match, ingredients, label: null });
    }
  }

  // Interactions, cautions, allergies (decided by code).
  const facts = await healthFacts(deps.sql);
  const askedIngredients = [...new Set(medicines.flatMap((m) => m.ingredients))];
  const current = currentIngredients(list).filter((c) => !askedIngredients.includes(c.ingredient));
  const profiles = new Map<string, IngredientProfile>();
  const profile = async (name: string) => {
    if (!profiles.has(name)) profiles.set(name, await profileIngredient(deps.sql, name));
    return profiles.get(name)!;
  };
  const interactions: InteractionResult[] = [];
  const cautions: Caution[] = [];
  const allergies: HealthFacts["allergies"] = [];
  const allergyFor = new Map<HealthFacts["allergies"][number], string[]>();
  for (const ing of askedIngredients) {
    const pr = await profile(ing);
    if (!pr.known) {
      noData.push(ing);
      await noteUnmatched(deps.sql, ing, "no_interaction_data");
    }
    for (const c of current) interactions.push(...(await interactionsBetween(deps.sql, pr, await profile(c.ingredient))));
    for (const c of await personalCautions(deps.sql, pr, facts)) {
      const same = cautions.find((x) => x.topic === c.topic && x.table?.no === c.table?.no);
      if (same) (same as any).medicines.push(displayName(ing));
      else cautions.push({ ...c, medicines: [displayName(ing)] } as Caution);
    }
    for (const a of allergyConflicts(pr, facts)) {
      if (!allergies.includes(a)) allergies.push(a);
      allergyFor.set(a, [...(allergyFor.get(a) ?? []), ing]);
    }
  }
  if (p.together) {
    for (let i = 0; i < medicines.length; i++) for (let j = i + 1; j < medicines.length; j++) {
      for (const a of medicines[i]!.ingredients) for (const b of medicines[j]!.ingredients) {
        if (a !== b) interactions.push(...(await interactionsBetween(deps.sql, await profile(a), await profile(b))));
      }
    }
  }
  for (const c of cautions) {
    const meds = (c as any).medicines as string[];
    c.text = `${meds.join(", ")}: ${c.text.replace(/^This medicine is/, meds.length > 1 ? "These medicines are" : "This medicine is")}`;
  }
  const fromName = (ingredient: string) => current.find((c) => c.ingredient === ingredient)?.from ?? [];
  const factList = buildFacts(interactions, cautions, allergies, fromName);
  const verdicts = medicines.map((m) => verdictFor(m.name, m.ingredients, {
    interactions, cautions, allergies, allergyFor, factList, fromName, noData, hasCurrent: current.length > 0
  }));
  const sources: SourceItem[] = factList.map((f) => ({
    id: f.id,
    type: f.kind,
    title: factSourceTitle(f),
    url: null,
    data: { title: f.title, severity: f.severity, ...f.detail }
  }));

  // FDA labels.
  const sections = p.label_sections;
  const perSection = clamp(Math.floor(LABEL_BUDGET / Math.max(1, medicines.length * sections.length)), 1200, 6000);
  let labelNo = 0;
  await Promise.all(medicines.map(async (m) => {
    if (!m.ingredients.length) return;
    try {
      const label = await findLabel(deps.sql, { ingredient: m.ingredients.join(" and "), brand: m.brand, route: m.route }, get)
        ?? (m.ingredients.length === 1 ? null : await findLabel(deps.sql, { ingredient: m.ingredients[0]!, brand: m.brand, route: m.route }, get));
      if (!label) {
        warnings.push(`No FDA label found for ${displayName(m.name)}.`);
        return;
      }
      m.label = { brand: label.brand, generic: label.generic, effective: label.effective, url: label.url, route: label.route };
      (m as any)._label = label;
    } catch (error) {
      warnings.push(`Couldn't reach openFDA for ${displayName(m.name)}: ${message(error)}`);
    }
  }));
  for (const m of medicines) {
    const label: Label | undefined = (m as any)._label;
    delete (m as any)._label;
    if (!label) continue;
    for (const s of sections) {
      const text = labelExcerpt(label, s, p.keywords, perSection);
      if (!text) continue;
      labelNo++;
      sources.push({
        id: `L${labelNo}`,
        type: "label",
        title: `FDA label, ${label.brand ?? displayName(label.generic)}${label.brand && label.generic ? ` (${label.generic})` : ""}: ${SECTION_TITLE[s]}${label.effective ? ` · ${label.effective.slice(0, 7)}` : ""}`,
        url: label.url,
        data: { medicine: displayName(m.name), label: label.brand ?? label.generic, route: label.route, section: SECTION_TITLE[s], text }
      });
    }
  }

  // PubMed.
  const papers: Paper[] = [];
  for (const q of p.literature) {
    try {
      for (const paper of await searchPubmed(deps.sql, q, PAPERS_PER_QUERY, get)) if (!papers.some((x) => x.pmid === paper.pmid)) papers.push(paper);
    } catch (error) {
      warnings.push(`Couldn't reach PubMed for "${q}": ${message(error)}`);
    }
  }
  papers.forEach((paper, i) => sources.push({
    id: `P${i + 1}`,
    type: "paper",
    title: `${paper.title} ${paper.journal}${paper.year ? ` ${paper.year}` : ""}.`,
    url: paper.url,
    data: { title: paper.title, journal: paper.journal, year: paper.year, type: studyType(paper.types), abstract: paper.abstract.slice(0, 2500) }
  }));

  // The record and their own notes.
  for (const r of await recordItems(deps.sql)) sources.push({ id: r.id, type: "record", title: `Your record: ${r.title}`, url: null, data: { title: r.title, data: r.data } });
  trials.forEach((t, i) => sources.push({
    id: `T${i + 1}`,
    type: "trial",
    title: `Your note: ${t.medicine}${t.dose ? `, ${t.dose}` : ""}`,
    url: null,
    data: { medicine: t.medicine, dose: t.dose, started: t.started_on, stopped: t.stopped_on, worked: t.worked, side_effects: t.side_effects, notes: t.notes }
  }));
  currentMeds.filter((m) => m.origin !== "trial_log").forEach((m, i) => sources.push({
    id: `M${i + 1}`,
    type: "medicine",
    title: `Your medicine: ${m.name}`,
    url: null,
    data: { name: m.name, ingredients: m.ingredients.map((x) => x.name), dose: m.dose, since: m.started, from: m.origin }
  }));

  const bundle = {
    question,
    today: new Date().toISOString().slice(0, 10),
    medicines_asked_about: medicines.map((m) => ({ name: m.name, group: m.group, ingredients: m.ingredients, has_fda_label: !!m.label })),
    verdicts: verdicts.map((v) => ({ medicine: v.medicine, tag: VERDICT_LABEL[v.level], reasons: v.reasons.map((r) => `${r.text} [${r.factId}]`), note: v.note })),
    current_medicines: currentMeds.map((m) => m.name),
    no_interaction_data_for: noData,
    unavailable: warnings,
    sources: sources.map((s) => ({ id: s.id, type: s.type, ...s.data }))
  };

  const { answer, issues } = await write(deps, bundle, sources, factList, question);
  return {
    ...base, ok: true, plan: p,
    medicines: medicines.map(({ brand: _b, route: _r, ...m }) => m),
    verdicts, facts: factList, sources, answer, checkIssues: issues, warnings, noData,
    checkedAgainst: currentMeds.map((m) => m.name), ms: elapsed(started)
  };
}

const RANK: Record<VerdictLevel, number> = { serious: 4, caution: 3, minor: 2, none: 1, unknown: 0 };
const worst = (levels: VerdictLevel[], fallback: VerdictLevel): VerdictLevel => levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), fallback);

function severityLevel(severity: string | null): VerdictLevel {
  if (severity === "Severe") return "serious";
  if (severity === "Mild") return "minor";
  return "caution"; // Moderate, Unknown severity, shared effect
}

export function verdictFor(
  name: string,
  ingredients: string[],
  ctx: {
    interactions: InteractionResult[];
    cautions: Caution[];
    allergies: HealthFacts["allergies"];
    allergyFor: Map<HealthFacts["allergies"][number], string[]>;
    factList: Fact[];
    fromName: (ingredient: string) => string[];
    noData: string[];
    hasCurrent: boolean;
  }
): Verdict {
  if (!ingredients.length) return { medicine: name, level: "unknown", reasons: [], note: "Not recognised as a medicine." };
  const reasons: Verdict["reasons"] = [];
  const mine = new Set(ingredients);
  const names = ingredients.map(displayName);
  ctx.interactions.forEach((r, i) => {
    if (!mine.has(r.a)) return;
    const other = ctx.fromName(r.b).join(", ") || displayName(r.b);
    const id = `I${i + 1}`;
    if (r.kind === "statement") {
      const rated = r.severity && r.severity !== "Unknown";
      const text = !rated
        ? `With ${other}: interaction listed, severity not rated (${r.source === "ddinter" ? "DDInter" : "BNF"}).`
        : r.source === "ddinter" ? `With ${other}: ${r.severity} (DDInter).` : `With ${other}: ${r.severity}. ${firstSentence(r.effect ?? r.text)}`;
      reasons.push({ level: severityLevel(r.severity), text, factId: id });
    } else {
      const effect = (r.table?.title ?? "shared effect").replace(/\bdrugs (that|with) /gi, "").toLowerCase();
      reasons.push({ level: "caution", text: `With ${other}: both ${effect}.`, factId: id });
    }
  });
  ctx.factList.filter((f) => f.kind === "caution").forEach((f) => {
    const c = ctx.cautions[Number(f.id.slice(1)) - 1]!;
    const meds = ((c as any).medicines as string[] | undefined) ?? [];
    if (!meds.some((m) => names.includes(m))) return;
    const statement = String((f.detail as any).statement).replace(/^[^:]*:\s*/, "");
    const values = c.values.map((v) => `${v.name} ${v.value ?? v.text ?? ""}${v.unit ? " " + v.unit : ""}`).join(", ");
    reasons.push({ level: c.topic === "age" ? "minor" : "caution", text: `${values ? `Your ${values}: ` : ""}${statement}`, factId: f.id });
  });
  ctx.factList.filter((f) => f.kind === "allergy").forEach((f) => {
    const a = ctx.allergies[Number(f.id.slice(1)) - 1]!;
    if ((ctx.allergyFor.get(a) ?? []).some((i) => mine.has(i))) reasons.push({ level: "serious", text: `Allergy on record: ${a.substance}.`, factId: f.id });
  });
  const unrated = (t: string) => (t.includes("severity not rated") ? 1 : 0);
  reasons.sort((a, b) => RANK[b.level] - RANK[a.level] || unrated(a.text) - unrated(b.text));
  const unknown = ingredients.every((i) => ctx.noData.includes(i));
  const level = worst(reasons.map((r) => r.level), unknown ? "unknown" : "none");
  const note = unknown && !reasons.length
    ? "Not in the interaction sources (it may be newer than them)."
    : !ctx.hasCurrent ? "No current medicines on record to check against; only your results were checked." : null;
  return { medicine: name, level, reasons, note };
}

function firstSentence(text: string): string {
  const s = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}

function studyType(types: string[]): string {
  const order = ["Practice Guideline", "Guideline", "Meta-Analysis", "Systematic Review", "Randomized Controlled Trial", "Review", "Observational Study"];
  return order.find((t) => types.includes(t)) ?? types.find((t) => t !== "Journal Article") ?? "Journal Article";
}

function factSourceTitle(f: Fact): string {
  const d = f.detail as any;
  if (f.kind === "interaction") return `${d.source === "bnf" ? `BNF${d.page ? `, p. ${d.page}` : ""}` : "DDInter"}: ${f.title}${f.severity ? ` (${f.severity})` : d.shared_effect ? ` (${d.shared_effect})` : ""}`;
  if (f.kind === "caution") return `Caution from your results: ${String(d.statement).split(":")[0]} (${f.title}${d.bnf_list ? `; BNF: ${d.bnf_list}` : ""})`;
  return f.title;
}

export function buildFacts(interactions: InteractionResult[], cautions: Caution[], allergies: HealthFacts["allergies"], fromName: (ingredient: string) => string[] = () => []): Fact[] {
  const out: Fact[] = [];
  interactions.forEach((r, i) => {
    const other = fromName(r.b);
    out.push({
      id: `I${i + 1}`,
      kind: "interaction",
      title: `${displayName(r.a)} + ${displayName(r.b)}${other.length ? ` (in ${other.join(", ")})` : ""}`,
      severity: r.kind === "statement" ? r.severity : null,
      detail: r.kind === "statement"
        ? { source: r.source, wording: r.source === "ddinter" ? null : r.text, effect: r.effect, prescriber_action: r.action, evidence: r.evidence, page: r.page }
        : { source: r.source, shared_effect: r.table?.title, wording: r.table?.intro, page: r.page }
    });
  });
  cautions.forEach((c, i) => {
    out.push({
      id: `C${i + 1}`,
      kind: "caution",
      title: c.topic.replace("_", " "),
      severity: null,
      detail: { statement: c.text, results: c.values.map((v) => ({ test: v.name, value: v.value ?? v.text, unit: v.unit, date: v.date, normal_range: rangeText(v.refLow, v.refHigh) })), bnf_list: c.table?.title ?? null, page: c.table?.page ?? null }
    });
  });
  allergies.forEach((a, i) => {
    out.push({ id: `A${i + 1}`, kind: "allergy", title: `Recorded allergy: ${a.substance}`, severity: a.criticality, detail: { substance: a.substance, criticality: a.criticality, reactions: a.reactions } });
  });
  return out;
}

function rangeText(low: number | null, high: number | null): string | null {
  if (low !== null && high !== null) return `${low}–${high}`;
  if (low !== null) return `above ${low}`;
  if (high !== null) return `below ${high}`;
  return null;
}

// ---------------------------------------------------------------- write

const WRITE_SYSTEM = `You answer a person's question about medicines, as an informed friend who has read their records and the references, not as their doctor. They will take your answer to their doctor. They want it short and clear: no essays.

You get the question, a VERDICT per medicine (a tag decided by code from the sources; never change or contradict it), and numbered SOURCES:
- I… interactions with their medicines (BNF or DDInter), severity decided by the source;
- C… cautions where a medicine meets their own results; A… allergy conflicts;
- L… passages from the US FDA prescribing information (labels); P… PubMed abstracts;
- H… their record (labs, blood pressure, conditions…); T… their own notes on medicines they tried; M… their current medicines.

Write:
- summary: at most 2 short sentences that answer the question directly.
- medicines: for each medicine in the verdicts, one plain sentence (max 25 words) saying what its tag means for them, citing the sources behind it.
- key_points: 3–5 bullets (max 30 words each) with what else matters for the question: the numbers asked for, how options differ, what explains a side effect, warning signs needing urgent care. Each cites its sources.
- comparison: only when the question compares medicines: columns are the medicines (row names go in each row's label), 3–6 rows of what matters for the question; each cell max 12 words with its sources. Otherwise null.
- questions: up to 4 short questions for their doctor or pharmacist.
- gaps: up to 3 short notes on what the sources couldn't answer.

Rules:
- Facts come only from the sources. Every number must appear in the sources cited for that line. Say whether a risk is relative or absolute.
- Interaction severity words (Severe, Moderate, Mild) must match the source exactly.
- Never tell them to start, stop, take, avoid, switch, or change the dose of a medicine, and never say a medicine is safe for them; turn such points into questions for their doctor.
- Side effects they had: say what the sources support, framed as possibilities, never a diagnosis.
- Source ids go only in cites, never in the text. Cite 1–3 sources per line.
Reply with JSON only.`;

async function write(deps: AskDeps, bundle: unknown, sources: SourceItem[], facts: Fact[], question: string): Promise<{ answer: Answer | null; issues: string[] }> {
  const events: RedactionEvent[] = [];
  const messages: Message[] = [{ role: "user", content: deps.guard.redactDeep(JSON.stringify(bundle, null, 1), events) }];
  const system = deps.guard.redactDeep(WRITE_SYSTEM, events);
  let last: Answer | null = null;
  let lastIssues: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let out: Answer;
    try {
      out = cleanAnswer(await callJson(deps, system, messages, Answer, "meds_answer", deps.model.effort ?? "low", 8_000), new Set(sources.map((x) => x.id)));
    } catch (error) {
      if (error instanceof BadJson && attempt === 1) {
        messages.push({ role: "assistant", content: error.text || "(empty)" }, { role: "user", content: "Reply only with the JSON object described." });
        lastIssues = ["the model's reply wasn't valid JSON"];
        continue;
      }
      throw error;
    }
    const issues = checkAnswer(out, sources, facts, question);
    if (!issues.length) return { answer: out, issues: [] };
    last = out;
    lastIssues = issues;
    if (attempt === 1) messages.push({ role: "assistant", content: JSON.stringify(out) }, { role: "user", content: `Fix these problems and reply with the corrected JSON:\n- ${issues.join("\n- ")}` });
  }
  return { answer: last ? scrub(last, sources, facts, question) : null, issues: lastIssues };
}

// ---------------------------------------------------------------- checks

const PRESCRIPTIVE = /\b(you should|you must|you need to|make sure (you|to))\s+(not\s+)?(take|stop|start|avoid|switch|change|increase|decrease|reduce|skip|use)\b|\b(stop|start|avoid|switch|skip)\s+(taking|using)\b|\b(increase|decrease|reduce|double|halve|lower|raise)\s+(your|the)\s+dose\b|\b(it is|it's|it is not|it's not)\s+(safe|fine|ok|okay)\s+(for you\s+)?to\s+(take|use)\b|\bdo not (take|use)\b|\bdon't (take|use)\b|\b(is|are) safe for you\b/i;
const SEVERITY_WORD = /\b(severe|moderate|mild)\b/gi;

// Digits attached to letters (HbA1c, T2, CYP3A4) aren't quantities.
function numbersIn(text: string): string[] {
  return (text.match(/(?<![A-Za-z\d.,])\d+(?:[.,]\d+)?(?![A-Za-z\d])/g) ?? []).map((n) => normNumber(n.replace(",", ".")));
}

const WORDS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", twelve: "12", twenty: "20", hundred: "100", thousand: "1000", half: "50", twice: "2", double: "2", once: "1" };

// Numbers a source supports: its digits plus spelled-out numbers ("one extra case").
function sourceNumbers(text: string): string[] {
  return [...numbersIn(text), ...(text.toLowerCase().match(/\b[a-z]+\b/g) ?? []).map((w) => WORDS[w]).filter((n): n is string => !!n)];
}

// The model sometimes writes source ids into the text ("[P1][L3]", "(H2–H6)")
// as well as in cites: remove known ids so they don't read as numbers.
export function stripIds(text: string, ids: Set<string>): string {
  const id = "[ICALPHTM]\\d+";
  const group = new RegExp(`\\s*[\\[(]\\s*(?:${id})(?:\\s*(?:[,;–-]|and)\\s*(?:${id}|\\d+))*\\s*[\\])]`, "g");
  let out = text.replace(group, (m) => ((m.match(new RegExp(id, "g")) ?? []).every((x) => ids.has(x)) ? "" : m));
  out = out.replace(new RegExp(`\\b${id}\\b`, "g"), (m) => (ids.has(m) ? "" : m));
  return out.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\(\)/g, "").replace(/\s+([.,;:])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

function cleanAnswer(a: Answer, ids: Set<string>): Answer {
  const c = (t: string) => stripIds(t, ids);
  // A first column named "Aspect" duplicates the row labels.
  if (a.comparison && a.comparison.columns.length > 1 && /^(aspect|feature|category|criteri(a|on)|attribute|dimension|parameter|item|topic|factor|comparison)s?$/i.test(a.comparison.columns[0]!.trim())) {
    const n = a.comparison.columns.length;
    a = { ...a, comparison: { ...a.comparison, columns: a.comparison.columns.slice(1), rows: a.comparison.rows.map((r) => ({ label: r.label, cells: r.cells.length === n ? r.cells.slice(1) : r.cells })) } };
  }
  return {
    summary: c(a.summary),
    medicines: a.medicines.map((m) => ({ name: m.name, plain: c(m.plain), cites: [...new Set(m.cites)] })),
    key_points: a.key_points.slice(0, 6).map((p) => ({ text: c(p.text), cites: [...new Set(p.cites)] })),
    comparison: a.comparison && { ...a.comparison, rows: a.comparison.rows.map((r) => ({ label: r.label, cells: r.cells.map((x) => ({ text: c(x.text), cites: [...new Set(x.cites)] })) })) },
    questions: a.questions.slice(0, 5).map(c),
    gaps: a.gaps.slice(0, 4).map(c)
  };
}

function normNumber(n: string): string {
  const v = Number(n);
  return Number.isFinite(v) ? String(v) : n;
}

interface Check { where: string; text: string; cites: string[] | null; words: number } // cites null = may use any source

function pieces(a: Answer): Check[] {
  // words: the length limit, with room (the prompt asks for less).
  const out: Check[] = [{ where: "summary", text: a.summary, cites: null, words: 60 }];
  a.medicines.forEach((m) => out.push({ where: `the line for ${m.name}`, text: m.plain, cites: m.cites, words: 40 }));
  a.key_points.forEach((p, i) => out.push({ where: `key point ${i + 1}`, text: p.text, cites: p.cites, words: 45 }));
  a.comparison?.rows.forEach((r) => r.cells.forEach((c, i) => out.push({ where: `table row "${r.label}", ${a.comparison!.columns[i] ?? `column ${i + 1}`}`, text: c.text, cites: c.cites, words: 20 })));
  a.questions.forEach((q, i) => out.push({ where: `question ${i + 1}`, text: q, cites: null, words: 40 }));
  a.gaps.forEach((g, i) => out.push({ where: `gap ${i + 1}`, text: g, cites: null, words: 40 }));
  return out;
}

function pieceIssues(c: Check, byId: Map<string, SourceItem>, facts: Fact[], allNumbers: Set<string>, questionNumbers: Set<string>): string[] {
  const issues: string[] = [];
  if (c.cites) {
    const unknown = c.cites.filter((id) => !byId.has(id));
    if (unknown.length) issues.push(`${c.where} cites ${unknown.join(", ")}, which aren't sources`);
    const allowed = new Set([...questionNumbers, ...c.cites.flatMap((id) => (byId.has(id) ? sourceNumbers(JSON.stringify(byId.get(id)!.data)) : []))]);
    for (const n of numbersIn(c.text)) {
      if (!allowed.has(n)) issues.push(`${c.where} uses the number ${n}, which isn't in the sources it cites (${c.cites.join(", ") || "none"})`);
    }
    const severities = c.cites.map((id) => facts.find((f) => f.id === id)).filter((f) => f?.kind === "interaction" && f.severity).map((f) => f!.severity!.toLowerCase());
    if (severities.length) {
      for (const w of c.text.match(SEVERITY_WORD) ?? []) {
        if (!severities.includes(w.toLowerCase())) issues.push(`${c.where} says "${w}" but the cited interaction is ${severities.join("/")}`);
      }
    }
  } else {
    for (const n of numbersIn(c.text)) if (!allNumbers.has(n) && !questionNumbers.has(n)) issues.push(`${c.where} uses the number ${n}, which isn't in any source`);
  }
  const words = c.text.split(/\s+/).filter(Boolean).length;
  if (words > c.words) issues.push(`${c.where} is ${words} words; keep it under ${Math.round(c.words * 0.7)}`);
  if (PRESCRIPTIVE.test(c.text)) issues.push(`${c.where} tells them what to do with a medicine ("${c.text.slice(0, 90)}"); turn it into a question for their doctor`);
  return issues;
}

export function checkAnswer(a: Answer, sources: SourceItem[], facts: Fact[], question: string): string[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const allNumbers = new Set(sources.flatMap((s) => sourceNumbers(JSON.stringify(s.data))));
  const questionNumbers = new Set(numbersIn(question));
  const issues = pieces(a).flatMap((c) => pieceIssues(c, byId, facts, allNumbers, questionNumbers));
  const cols = a.comparison?.columns.length ?? 0;
  a.comparison?.rows.forEach((r) => {
    if (r.cells.length !== cols) issues.push(`table row "${r.label}" has ${r.cells.length} cells for ${cols} columns`);
  });
  return issues;
}

// After the retry: drop what still fails.
function scrub(a: Answer, sources: SourceItem[], facts: Fact[], question: string): Answer {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const allNumbers = new Set(sources.flatMap((s) => sourceNumbers(JSON.stringify(s.data))));
  const qn = new Set(numbersIn(question));
  const ok = (text: string, cites: string[] | null) => pieceIssues({ where: "", text, cites: cites?.filter((id) => byId.has(id)) ?? null, words: 1000 }, byId, facts, allNumbers, qn).length === 0;
  const keepSentences = (text: string, cites: string[] | null) => text.split(/(?<=[.!?])\s+/).filter((s) => ok(s, cites)).join(" ");
  return {
    summary: keepSentences(a.summary, null),
    medicines: a.medicines.map((m) => ({ name: m.name, plain: keepSentences(m.plain, m.cites), cites: m.cites.filter((id) => byId.has(id)) })).filter((m) => m.plain),
    key_points: a.key_points.map((p) => ({ text: keepSentences(p.text, p.cites), cites: p.cites.filter((id) => byId.has(id)) })).filter((p) => p.text),
    comparison: a.comparison && {
      ...a.comparison,
      rows: a.comparison.rows.map((r) => ({ label: r.label, cells: r.cells.map((c) => (ok(c.text, c.cites) ? { ...c, cites: c.cites.filter((id) => byId.has(id)) } : { text: "—", cites: [] })) }))
    },
    questions: a.questions.filter((q) => ok(q, null)),
    gaps: a.gaps.filter((g) => ok(g, null))
  };
}

// ---------------------------------------------------------------- model

class BadJson extends Error {
  constructor(readonly text: string) {
    super("The model's reply wasn't valid JSON.");
  }
}

async function callJson<T extends z.ZodType>(deps: AskDeps, system: string, messages: Message[], schema: T, purpose: string, effort: ModelChoice["effort"], maxTokens: number): Promise<z.infer<T>> {
  const jsonSchema = providerSchema(schema);
  for (let attempt = 1; ; attempt++) {
    try {
      const raw = await deps.adapter.call({ model: deps.model.model, effort, system, messages, jsonSchema, maxTokens, timeoutMs: 240_000, signal: deps.signal, purpose });
      const text = textOf(raw.content);
      try {
        return schema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")));
      } catch {
        throw new BadJson(text);
      }
    } catch (error) {
      if (!(error instanceof RetryableModelError) || attempt === 2) throw error instanceof Error ? error : new ModelError(String(error));
      await Bun.sleep(800);
    }
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}
export const cleanAnswerForTest = cleanAnswer;
