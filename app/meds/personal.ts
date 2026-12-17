import type { SQL } from "bun";
import { effectTablesFor, type IngredientProfile } from "./interactions";
import { normName } from "./names";

// Personal checks: the person's own results next to what the BNF says a
// medicine does. Code decides every caution; the model only explains them.
//
// The BNF's shared-effect tables say what a drug does to the body (harms the
// kidneys, raises potassium, lowers blood pressure…). A caution is raised
// when the drug is in such a table AND the matching result is out of range.

export interface LabValue {
  name: string;
  value: number | null;
  text: string | null;
  unit: string | null;
  date: string | null;
  flag: string | null; // 'H' | 'L' | 'A' | null
  refLow: number | null;
  refHigh: number | null;
}

export interface HealthFacts {
  age: number | null;
  labs: Record<string, LabValue | null>; // egfr, creatinine, alt, ast, bilirubin, potassium, sodium
  bp: { systolic: number | null; diastolic: number | null; date: string | null } | null;
  allergies: { substance: string; criticality: string | null; reactions: string | null }[];
  conditions: string[];
}

export interface Caution {
  topic: "kidney" | "liver" | "potassium" | "sodium" | "blood_pressure" | "heart_rhythm" | "age";
  text: string; // plain statement of the fact pattern, from code
  values: LabValue[];
  table: { no: number; title: string; page: number | null } | null;
}

const LABS: Record<string, { loinc: string[]; names: RegExp }> = {
  egfr: { loinc: ["33914-3", "48642-3", "48643-1", "62238-1", "98979-8", "88293-6", "88294-4", "50044-7", "69405-9"], names: /\be?gfr\b|glomerular filtration/i },
  creatinine: { loinc: ["2160-0", "38483-4"], names: /^creatinine\b(?!.*(urine|clearance|ratio))/i },
  alt: { loinc: ["1742-6", "1743-4", "1744-2"], names: /\b(alt|alanine aminotransferase|sgpt)\b/i },
  ast: { loinc: ["1920-8"], names: /\b(ast|aspartate aminotransferase|sgot)\b/i },
  bilirubin: { loinc: ["1975-2", "42719-5"], names: /bilirubin,? total|total bilirubin/i },
  potassium: { loinc: ["2823-3", "6298-4"], names: /^potassium\b/i },
  sodium: { loinc: ["2951-2", "2947-0"], names: /^sodium\b/i }
};

export async function healthFacts(sql: SQL): Promise<HealthFacts> {
  const [profile] = await sql`SELECT age_years FROM agent.v_profile`;
  const allCodes = Object.values(LABS).flatMap((l) => l.loinc);
  const labRows = (await sql`
    SELECT loinc_code, test_name, value_num, value_text, unit, effective_date::text AS date, flag, ref_low, ref_high
    FROM agent.v_lab_results
    WHERE possible_duplicate_of IS NULL
      AND (loinc_code IN ${sql(allCodes)} OR test_name ~* ${"gfr|glomerular|creatinine|alanine|aspartate|\\malt\\M|\\mast\\M|bilirubin|potassium|sodium"})
    ORDER BY effective_date DESC NULLS LAST`) as any[];
  const labs: Record<string, LabValue | null> = {};
  for (const [key, def] of Object.entries(LABS)) {
    const row = labRows.find((r) => (r.loinc_code && def.loinc.includes(r.loinc_code)) || (!r.loinc_code && def.names.test(r.test_name ?? "")));
    labs[key] = row
      ? { name: row.test_name, value: row.value_num === null ? null : Number(row.value_num), text: row.value_text, unit: row.unit, date: row.date, flag: row.flag, refLow: num(row.ref_low), refHigh: num(row.ref_high) }
      : null;
  }
  const [sys] = await sql`SELECT value_num, effective_date::text AS date FROM agent.v_vitals WHERE vital = 'systolic_bp' AND value_num IS NOT NULL ORDER BY effective_at DESC NULLS LAST LIMIT 1`;
  const [dia] = await sql`SELECT value_num, effective_date::text AS date FROM agent.v_vitals WHERE vital = 'diastolic_bp' AND value_num IS NOT NULL ORDER BY effective_at DESC NULLS LAST LIMIT 1`;
  const allergies = (await sql`
    SELECT substance, criticality, array_to_string(reactions, ', ') AS reactions
    FROM agent.v_allergies WHERE coalesce(clinical_status, 'active') NOT IN ('inactive', 'resolved') AND substance IS NOT NULL`) as any[];
  const conditions = (await sql`
    SELECT DISTINCT name FROM agent.v_conditions
    WHERE name IS NOT NULL AND coalesce(clinical_status, 'active') IN ('active', 'recurrence', 'relapse')`) as any[];
  return {
    age: profile?.age_years ?? null,
    labs,
    bp: sys || dia ? { systolic: num(sys?.value_num), diastolic: num(dia?.value_num), date: sys?.date ?? dia?.date ?? null } : null,
    allergies: allergies.map((a) => ({ substance: a.substance, criticality: a.criticality, reactions: a.reactions || null })),
    conditions: conditions.map((c) => c.name)
  };
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function isHigh(v: LabValue | null): boolean {
  if (!v) return false;
  if (v.flag === "H" || v.flag === "HH") return true;
  return v.value !== null && v.refHigh !== null && v.value > v.refHigh;
}

export function isLow(v: LabValue | null): boolean {
  if (!v) return false;
  if (v.flag === "L" || v.flag === "LL") return true;
  return v.value !== null && v.refLow !== null && v.value < v.refLow;
}

// eGFR below 60 is reduced kidney function (CKD stage 3 or worse), whatever
// the lab's printed range (often ">60" or ">90").
export function reducedKidney(egfr: LabValue | null): boolean {
  return egfr?.value !== null && egfr?.value !== undefined && egfr.value < 60;
}

type Table = { no: number; title: string; intro: string | null; page: number | null };
const has = (tables: Table[], re: RegExp) => tables.find((t) => re.test(t.title));

export async function personalCautions(sql: SQL, p: IngredientProfile, facts: HealthFacts): Promise<Caution[]> {
  const tables = await effectTablesFor(sql, p);
  const ref = (t: Table | undefined) => (t ? { no: t.no, title: t.title, page: t.page } : null);
  const out: Caution[] = [];
  const L = facts.labs;

  const nephro = has(tables, /nephrotoxic/i);
  if (nephro && (reducedKidney(L.egfr) || isHigh(L.creatinine))) {
    out.push({ topic: "kidney", text: "This medicine is on the BNF list of drugs that can harm the kidneys, and the latest kidney result is below normal.", values: [L.egfr, L.creatinine].filter(Boolean) as LabValue[], table: ref(nephro) });
  } else if (reducedKidney(L.egfr)) {
    out.push({ topic: "kidney", text: "Kidney function is below normal; reduced kidney function affects how many medicines are cleared and raises the risk from interactions.", values: [L.egfr!], table: null });
  }

  const hepato = has(tables, /hepatotoxic/i);
  const liverHigh = [L.alt, L.ast, L.bilirubin].filter((v) => isHigh(v)) as LabValue[];
  if (hepato && liverHigh.length) {
    out.push({ topic: "liver", text: "This medicine is on the BNF list of drugs that can harm the liver, and a recent liver result is above normal.", values: liverHigh, table: ref(hepato) });
  }

  const raisesK = has(tables, /increase serum potassium/i);
  if (raisesK && isHigh(L.potassium)) {
    out.push({ topic: "potassium", text: "This medicine can raise potassium, and the latest potassium result is above normal.", values: [L.potassium!], table: ref(raisesK) });
  }
  const lowersK = has(tables, /reduce serum potassium/i);
  if (lowersK && isLow(L.potassium)) {
    out.push({ topic: "potassium", text: "This medicine can lower potassium, and the latest potassium result is below normal.", values: [L.potassium!], table: ref(lowersK) });
  }
  const qt = has(tables, /QT/i);
  if (qt && isLow(L.potassium)) {
    out.push({ topic: "heart_rhythm", text: "This medicine can affect heart rhythm (QT interval); low potassium adds to that risk, and the latest potassium result is below normal.", values: [L.potassium!], table: ref(qt) });
  }

  const hypoNa = has(tables, /hyponatraemia/i);
  if (hypoNa && isLow(L.sodium)) {
    out.push({ topic: "sodium", text: "This medicine can lower sodium, and the latest sodium result is below normal.", values: [L.sodium!], table: ref(hypoNa) });
  }

  const hypotension = has(tables, /hypotension/i);
  if (hypotension && facts.bp?.systolic !== null && facts.bp?.systolic !== undefined && facts.bp.systolic < 100) {
    out.push({
      topic: "blood_pressure",
      text: "This medicine can lower blood pressure, and the latest recorded blood pressure is already low.",
      values: [{ name: "Systolic blood pressure", value: facts.bp.systolic, text: null, unit: "mmHg", date: facts.bp.date, flag: "L", refLow: 100, refHigh: null }],
      table: ref(hypotension)
    });
  }

  if (facts.age !== null && facts.age >= 65) {
    out.push({ topic: "age", text: "People over 65 are at higher risk from drug interactions and side effects (BNF).", values: [], table: null });
  }
  return out;
}

// A recorded allergy whose substance names the ingredient or one of its classes.
export function allergyConflicts(p: IngredientProfile, facts: HealthFacts): HealthFacts["allergies"] {
  const words = [...p.names, ...p.classes].filter((w) => w.length > 3);
  return facts.allergies.filter((a) => {
    const s = normName(a.substance);
    return s.length > 3 && words.some((w) => s.includes(w) || w.includes(s));
  });
}
