import type { SQL } from "bun";
import { normName } from "./names";
import { resolveMedicine, type Fetcher, type Ingredient } from "./rxnorm";

// The person's medicines in one list: hospital prescriptions
// (agent.v_prescriptions, "prescribed, not confirmed as taken"), medicines
// they reported (agent.v_medication_statements), and their trial log. Each
// gets its ingredients from RxNorm.

export interface Medicine {
  name: string;
  origin: "prescription" | "reported" | "trial_log";
  current: boolean;
  status: string | null;
  dose: string | null;
  started: string | null; // YYYY-MM-DD
  stopped: string | null;
  ingredients: Ingredient[];
  matched: boolean;
}

// FHIR statuses that mean "being taken now".
const CURRENT_RX = new Set(["active", "on-hold", "draft", "unknown", ""]);
const CURRENT_STATEMENT = new Set(["active", "intended", "unknown", ""]);

export async function medicineList(sql: SQL, get?: Fetcher): Promise<Medicine[]> {
  const rx = (await sql`
    SELECT medication AS name, status, dosage_text AS dose, authored_date::text AS started, rxnorm_codes
    FROM agent.v_prescriptions WHERE medication IS NOT NULL
    ORDER BY authored_date DESC NULLS LAST`) as any[];
  const st = (await sql`
    SELECT medication AS name, status, dosage_text AS dose, not_taken,
           (effective_start AT TIME ZONE 'UTC')::date::text AS started, (effective_end AT TIME ZONE 'UTC')::date::text AS stopped
    FROM agent.v_medication_statements WHERE medication IS NOT NULL
    ORDER BY effective_start DESC NULLS LAST`) as any[];
  const trials = (await sql`
    SELECT medicine AS name, dose, started_on::text AS started, stopped_on::text AS stopped
    FROM meds.trial_log ORDER BY coalesce(started_on, created_at::date) DESC`) as any[];

  const out: Medicine[] = [];
  const seen = new Set<string>();
  const add = async (m: Omit<Medicine, "ingredients" | "matched">, codes: string[] | null) => {
    // One row per name and origin; the newest wins (rows are newest first).
    const key = `${m.origin}|${normName(m.name)}`;
    if (seen.has(key)) return;
    seen.add(key);
    let ingredients: Ingredient[] = [];
    let matched = false;
    try {
      const r = await resolveMedicine(sql, m.name, codes, get);
      ingredients = r.ingredients;
      matched = r.status === "matched";
    } catch {
      // RxNav unreachable: listed without ingredients, retried next time.
    }
    out.push({ ...m, ingredients, matched });
  };

  for (const r of rx) {
    const status = (r.status ?? "").toLowerCase();
    await add({ name: r.name, origin: "prescription", current: CURRENT_RX.has(status), status: r.status, dose: r.dose, started: r.started, stopped: null }, r.rxnorm_codes);
  }
  for (const r of st) {
    const status = (r.status ?? "").toLowerCase();
    const current = !r.not_taken && CURRENT_STATEMENT.has(status) && (!r.stopped || r.stopped >= new Date().toISOString().slice(0, 10));
    await add({ name: r.name, origin: "reported", current, status: r.status, dose: r.dose, started: r.started, stopped: r.stopped }, null);
  }
  for (const r of trials) {
    const current = !r.stopped;
    await add({ name: r.name, origin: "trial_log", current, status: current ? "taking" : "stopped", dose: r.dose, started: r.started, stopped: r.stopped }, null);
  }
  return out;
}

// Ingredients of the medicines taken now, each once, with the medicine names
// they come from.
export function currentIngredients(list: Medicine[]): { ingredient: string; from: string[] }[] {
  const map = new Map<string, Set<string>>();
  for (const m of list) {
    if (!m.current) continue;
    for (const i of m.ingredients) {
      const set = map.get(i.name) ?? new Set<string>();
      set.add(m.name);
      map.set(i.name, set);
    }
  }
  return [...map.entries()].map(([ingredient, from]) => ({ ingredient, from: [...from] }));
}
