import type { SQL } from "bun";
import { cached, httpGet, stripTags, type HttpGet } from "./web";

// US FDA prescribing information ("drug labels") from openFDA: free, public
// domain, no key. Gives each medicine's mechanism, side-effect rates from its
// trials, warnings, interactions and trial results. Over-the-counter labels
// (Drug Facts) use different fields; both are mapped to the same sections.

export const LABEL_SECTIONS = ["mechanism", "side_effects", "warnings", "interactions", "kidney_liver", "efficacy", "dosing"] as const;
export type LabelSection = (typeof LABEL_SECTIONS)[number];

const FIELDS: Record<LabelSection, string[]> = {
  mechanism: ["mechanism_of_action", "pharmacodynamics", "purpose"],
  side_effects: ["adverse_reactions", "adverse_reactions_table", "stop_use"],
  warnings: ["boxed_warning", "warnings_and_cautions", "warnings", "contraindications", "do_not_use", "ask_doctor", "ask_doctor_or_pharmacist"],
  interactions: ["drug_interactions"],
  kidney_liver: ["use_in_specific_populations", "geriatric_use"],
  efficacy: ["clinical_studies", "clinical_studies_table"],
  dosing: ["dosage_and_administration", "dosage_forms_and_strengths"]
};
const ALL_FIELDS = [...new Set(Object.values(FIELDS).flat())];

export const SECTION_TITLE: Record<LabelSection, string> = {
  mechanism: "How it works",
  side_effects: "Side effects",
  warnings: "Warnings",
  interactions: "Drug interactions",
  kidney_liver: "Kidney, liver and age",
  efficacy: "Trial results",
  dosing: "Dosing"
};

export interface Label {
  setId: string;
  brand: string | null;
  generic: string;
  route: string | null;
  productType: string | null;
  effective: string | null; // YYYY-MM-DD
  url: string;
  fields: Record<string, string>;
}

export interface LabelRequest {
  ingredient: string; // RxNorm ingredient name, e.g. "tirzepatide"
  brand?: string | null;
  route?: "oral" | "topical" | "injection" | "any" | null;
}

const BASE = "https://api.fda.gov/drug/label.json";
const ROUTES: Record<string, string> = { oral: "ORAL", topical: "TOPICAL", injection: "SUBCUTANEOUS" };

export async function findLabel(sql: SQL, req: LabelRequest, get: HttpGet = httpGet): Promise<Label | null> {
  const ingredient = req.ingredient.toLowerCase().trim();
  const route = req.route && req.route !== "any" ? req.route : null;
  const key = `fda2:${ingredient}|${req.brand?.toLowerCase().trim() ?? ""}|${route ?? ""}`;
  return cached(sql, key, 30, async () => {
    const q = (s: string) => s.replace(/"/g, "");
    const searches: string[] = [];
    if (req.brand) searches.push(`openfda.brand_name.exact:"${q(req.brand.toUpperCase())}"`);
    const byName = `openfda.generic_name:"${q(ingredient)}"`;
    const routeClause = route === "injection"
      ? ` AND (openfda.route:"SUBCUTANEOUS" OR openfda.route:"INTRAVENOUS" OR openfda.route:"INTRAMUSCULAR")`
      : route ? ` AND openfda.route:"${ROUTES[route]}"` : "";
    searches.push(`${byName}${routeClause} AND openfda.product_type:"HUMAN PRESCRIPTION DRUG"`, `${byName}${routeClause}`);
    if (routeClause) searches.push(byName);
    for (const search of searches) {
      const res = await get(`${BASE}?search=${encodeURIComponent(search)}&limit=25`);
      if (res.status === 404) continue;
      if (res.status !== 200) throw new Error(`openFDA returned ${res.status}`);
      const best = pickLabel(JSON.parse(res.text).results ?? [], ingredient, !!req.brand && search.includes("brand_name"));
      if (best) return toLabel(best);
    }
    return null;
  });
}

// Single-ingredient labels only; the most complete, then the newest.
function pickLabel(results: any[], ingredient: string, byBrand: boolean): any | null {
  const token = ingredient.split(/\s+/)[0]!;
  const single = results.filter((r) => {
    const names: string[] = r.openfda?.generic_name ?? [];
    // "OLMESARTAN MEDOXOMIL-HYDROCHLOROTHIAZIDE" is a combination: the name must start with the ingredient.
    return names.length > 0 && names.every((n) => !/\band\b|,|\/|\w-\w/i.test(n)) && (byBrand || names.some((n) => n.toLowerCase().split(/\s+/)[0] === token));
  });
  const score = (r: any) => ALL_FIELDS.filter((f) => r[f]).length + (r.adverse_reactions ? 5 : 0) + (r.mechanism_of_action ? 2 : 0);
  single.sort((a, b) => score(b) - score(a) || String(b.effective_time ?? "").localeCompare(String(a.effective_time ?? "")));
  return single[0] ?? null;
}

function toLabel(r: any): Label {
  const fields: Record<string, string> = {};
  for (const f of ALL_FIELDS) {
    if (!r[f]) continue;
    const parts: string[] = Array.isArray(r[f]) ? r[f] : [String(r[f])];
    fields[f] = (f.endsWith("_table") ? parts.map(tableText) : parts.map(cleanText)).join("\n").slice(0, 30_000);
  }
  const eff = String(r.effective_time ?? "");
  return {
    setId: r.set_id,
    brand: r.openfda?.brand_name?.[0] ?? null,
    generic: (r.openfda?.generic_name?.[0] ?? "").toLowerCase(),
    route: r.openfda?.route?.[0]?.toLowerCase() ?? null,
    productType: r.openfda?.product_type?.[0] ?? null,
    effective: eff.length === 8 ? `${eff.slice(0, 4)}-${eff.slice(4, 6)}-${eff.slice(6)}` : null,
    url: `https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=${r.set_id}`,
    fields
  };
}

function cleanText(s: string): string {
  return stripTags(s).replace(/\s+/g, " ").replace(/\[\s*see [^\]]*\]/gi, "").replace(/\(\s*\d+(\.\d+)*\s*\)/g, "").replace(/\s{2,}/g, " ").replace(/\s+([.,;:])/g, "$1").trim();
}

// HTML table -> "caption / cell | cell" lines, footnotes kept.
export function tableText(html: string): string {
  const caption = html.match(/<caption>([\s\S]*?)<\/caption>/i)?.[1];
  const foot = html.match(/<tfoot>([\s\S]*?)<\/tfoot>/i)?.[1] ?? "";
  const body = html.replace(/<tfoot>[\s\S]*?<\/tfoot>/i, "").replace(/<caption>[\s\S]*?<\/caption>/i, "");
  const rows = body.split(/<\/tr>/i).map((row) =>
    row.split(/<\/t[dh]>/i).map((c) => stripTags(c).replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ")
  ).filter(Boolean);
  const notes = stripTags(foot).replace(/\s+/g, " ").trim();
  return [caption ? stripTags(caption).replace(/\s+/g, " ") : null, ...rows, notes ? `Notes: ${notes}` : null].filter(Boolean).join("\n");
}

// The parts of the label that answer the question: the start of each section
// (where labels summarise) plus passages mentioning the question's keywords.
export function labelExcerpt(label: Label, section: LabelSection, keywords: string[], budget: number): string {
  const text = FIELDS[section].map((f) => label.fields[f]).filter(Boolean).join("\n");
  if (text.length <= budget) return text;
  const head = Math.floor(budget * 0.55);
  let out = text.slice(0, head);
  const words = keywords.map((k) => k.toLowerCase().trim()).filter((k) => k.length > 2);
  if (words.length) {
    const rest = text.slice(head);
    const chunks = rest.split(/(?<=[.!?])\s+|\n/);
    for (const c of chunks) {
      if (out.length >= budget) break;
      if (words.some((w) => c.toLowerCase().includes(w))) out += " … " + c.slice(0, budget - out.length);
    }
  }
  if (out.length < budget) out += " " + text.slice(head, head + (budget - out.length));
  return out.trim();
}
