import type { SQL } from "bun";
import { normName } from "./names";

// Medicine name -> active ingredients, through RxNav (the US National Library
// of Medicine's free RxNorm API). "Advil 200 mg" -> ibuprofen. Results are
// cached in meds.rxnorm_cache, so each name is looked up once.
//
// What leaves the Mac: the medicine name only.

const RXNAV = "https://rxnav.nlm.nih.gov/REST";
// RxNav's approximate match scores each candidate; below this the name is
// treated as not recognised rather than guessed.
const MIN_SCORE = 7;

export interface Ingredient {
  rxcui: string;
  name: string; // lower case, RxNorm spelling
}

export interface RxMatch {
  query: string;
  status: "matched" | "unmatched";
  rxcui: string | null;
  matchedName: string | null;
  ingredients: Ingredient[];
}

export type Fetcher = (url: string) => Promise<any>;

const defaultFetcher: Fetcher = async (url) => {
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`RxNav ${res.status} for ${url}`);
  return res.json();
};

// Ingredient-level term types: ingredient, multiple ingredients, precise ingredient.
const INGREDIENT_TTY = new Set(["IN", "MIN", "PIN"]);

async function ingredientsOf(rxcui: string, get: Fetcher): Promise<{ name: string | null; ingredients: Ingredient[] }> {
  const props = (await get(`${RXNAV}/rxcui/${rxcui}/properties.json`))?.properties;
  const name: string | null = props?.name ?? null;
  if (props && props.tty === "IN") return { name, ingredients: [{ rxcui, name: normName(props.name) }] };
  // Everything else (brands, clinical drugs, PIN, MIN): the related ingredients.
  const related = await get(`${RXNAV}/rxcui/${rxcui}/related.json?tty=IN`);
  const groups: any[] = related?.relatedGroup?.conceptGroup ?? [];
  const ingredients: Ingredient[] = [];
  for (const g of groups) {
    for (const c of g.conceptProperties ?? []) ingredients.push({ rxcui: String(c.rxcui), name: normName(c.name) });
  }
  if (!ingredients.length && props && INGREDIENT_TTY.has(props.tty)) ingredients.push({ rxcui, name: normName(props.name) });
  return { name, ingredients: dedupe(ingredients) };
}

function dedupe(list: Ingredient[]): Ingredient[] {
  return [...new Map(list.map((i) => [i.rxcui, i])).values()];
}

// Strip what RxNav's matcher stumbles on: strengths, forms, packaging words.
export function cleanQuery(name: string): string {
  return normName(name)
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|µg|g|ml|iu|units?|%)\b(\s*\/\s*\d*(\.\d+)?\s*(ml|g|dose|actuation)?)?/g, " ")
    .replace(/\b(oral|tablets?|tabs?|capsules?|caps|solution|suspension|syrup|injection|cream|ointment|gel|patch|inhaler|spray|drops|er|xr|sr|cr|dr|extended release|delayed release|film coated|chewable|daily|as needed|prn)\b/g, " ")
    .replace(/[()\[\],;:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function lookupByName(name: string, get: Fetcher = defaultFetcher): Promise<RxMatch> {
  const query = normName(name);
  const term = cleanQuery(name) || query;
  // Exact name first (fast, no guessing), then the approximate matcher.
  const exact = await get(`${RXNAV}/rxcui.json?name=${encodeURIComponent(term)}&search=2`);
  let rxcui: string | null = exact?.idGroup?.rxnormId?.[0] ?? null;
  if (!rxcui) {
    const approx = await get(`${RXNAV}/approximateTerm.json?term=${encodeURIComponent(term)}&maxEntries=5`);
    const best = (approx?.approximateGroup?.candidate ?? []).find((c: any) => Number(c.score) >= MIN_SCORE && c.rxcui);
    rxcui = best ? String(best.rxcui) : null;
  }
  if (!rxcui) return { query, status: "unmatched", rxcui: null, matchedName: null, ingredients: [] };
  const { name: matchedName, ingredients } = await ingredientsOf(rxcui, get);
  return { query, status: ingredients.length ? "matched" : "unmatched", rxcui, matchedName, ingredients };
}

export async function lookupByCode(rxcui: string, get: Fetcher = defaultFetcher): Promise<RxMatch> {
  const { name, ingredients } = await ingredientsOf(rxcui, get);
  return { query: `rxcui:${rxcui}`, status: ingredients.length ? "matched" : "unmatched", rxcui, matchedName: name, ingredients };
}

// Cached lookup. A prescription's RxNorm code is used when there is one; the
// name otherwise. Network errors are not cached (the next view retries).
export async function resolveMedicine(sql: SQL, name: string, rxcuiCodes: string[] | null = null, get: Fetcher = defaultFetcher): Promise<RxMatch> {
  const code = rxcuiCodes?.find((c) => /^\d+$/.test(c)) ?? null;
  const key = code ? `rxcui:${code}` : normName(name);
  const [cached] = await sql`SELECT query, status, rxcui, matched_name, ingredients FROM meds.rxnorm_cache WHERE query = ${key}`;
  if (cached) {
    return { query: cached.query, status: cached.status, rxcui: cached.rxcui, matchedName: cached.matched_name, ingredients: cached.ingredients };
  }
  let match = code ? await lookupByCode(code, get) : await lookupByName(name, get);
  // A code that RxNav no longer knows: fall back to the name.
  if (code && match.status === "unmatched" && name) match = { ...(await lookupByName(name, get)), query: key };
  await sql`
    INSERT INTO meds.rxnorm_cache (query, rxcui, matched_name, ingredients, status)
    VALUES (${key}, ${match.rxcui}, ${match.matchedName}, ${JSON.stringify(match.ingredients)}::text::jsonb, ${match.status})
    ON CONFLICT (query) DO UPDATE SET rxcui = EXCLUDED.rxcui, matched_name = EXCLUDED.matched_name,
      ingredients = EXCLUDED.ingredients, status = EXCLUDED.status, looked_up_at = now()
  `;
  if (match.status === "unmatched") await noteUnmatched(sql, name, "rxnorm");
  return match;
}

export async function noteUnmatched(sql: SQL, name: string, reason: "rxnorm" | "no_interaction_data"): Promise<void> {
  await sql`
    INSERT INTO meds.unmatched (name, reason) VALUES (${normName(name)}, ${reason})
    ON CONFLICT (name, reason) DO UPDATE SET last_seen = now(), seen_count = meds.unmatched.seen_count + 1
  `;
}
