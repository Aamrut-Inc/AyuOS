import type { SQL } from "bun";

// The parts of the record a medicine question can need: lab trends (kidney,
// liver, metabolic, lipids, muscle), blood pressure, weight, conditions,
// family history. Each becomes an H item the answer can cite.

export interface RecordItem {
  id: string; // H1…
  kind: "profile" | "lab" | "vital" | "conditions" | "family_history";
  title: string;
  data: unknown;
}

const PANEL: { key: string; title: string; loinc: string[]; names: RegExp }[] = [
  { key: "hba1c", title: "HbA1c", loinc: ["4548-4", "17856-6", "59261-8"], names: /a1c|glycated h(a)?emoglobin/i },
  { key: "glucose", title: "Fasting glucose", loinc: ["1558-6", "2345-7"], names: /^glucose\b(?!.*(urine|tolerance))/i },
  { key: "ldl", title: "LDL cholesterol", loinc: ["13457-7", "18262-6", "2089-1"], names: /\bldl\b/i },
  { key: "hdl", title: "HDL cholesterol", loinc: ["2085-9"], names: /\bhdl\b/i },
  { key: "triglycerides", title: "Triglycerides", loinc: ["2571-8"], names: /triglyceride/i },
  { key: "cholesterol_total", title: "Total cholesterol", loinc: ["2093-3"], names: /^cholesterol,? total|^total cholesterol/i },
  { key: "apob", title: "ApoB", loinc: ["1884-6"], names: /apolipoprotein b|\bapo ?b\b/i },
  { key: "lpa", title: "Lipoprotein(a)", loinc: ["10835-7", "43583-4"], names: /lipoprotein\s*\(a\)|\blp\(a\)/i },
  { key: "egfr", title: "eGFR", loinc: ["33914-3", "48642-3", "48643-1", "62238-1", "98979-8", "88293-6", "88294-4", "50044-7", "69405-9"], names: /\be?gfr\b|glomerular filtration/i },
  { key: "creatinine", title: "Creatinine", loinc: ["2160-0", "38483-4"], names: /^creatinine\b(?!.*(urine|clearance|ratio))/i },
  { key: "potassium", title: "Potassium", loinc: ["2823-3", "6298-4"], names: /^potassium\b/i },
  { key: "sodium", title: "Sodium", loinc: ["2951-2", "2947-0"], names: /^sodium\b/i },
  { key: "alt", title: "ALT", loinc: ["1742-6", "1743-4", "1744-2"], names: /\b(alt|alanine aminotransferase|sgpt)\b/i },
  { key: "ast", title: "AST", loinc: ["1920-8"], names: /\b(ast|aspartate aminotransferase|sgot)\b/i },
  { key: "bilirubin_total", title: "Bilirubin", loinc: ["1975-2", "42719-5"], names: /bilirubin,? total|total bilirubin/i },
  { key: "ck", title: "Creatine kinase", loinc: ["2157-6"], names: /creatine kinase|\bcpk\b|^ck\b/i },
  { key: "tsh", title: "TSH", loinc: ["3016-3", "11580-8"], names: /\btsh\b|thyroid stimulating/i },
  { key: "uric_acid", title: "Uric acid", loinc: ["3084-1"], names: /uric acid|urate/i }
];

const PER_LAB = 5;

export async function recordItems(sql: SQL): Promise<RecordItem[]> {
  const items: Omit<RecordItem, "id">[] = [];
  const [profile] = await sql`SELECT age_years, recorded_sex FROM agent.v_profile`;
  if (profile) items.push({ kind: "profile", title: "Age and sex", data: { age: profile.age_years, sex: profile.recorded_sex } });

  const conditions = (await sql`
    SELECT DISTINCT name, clinical_status FROM agent.v_conditions WHERE name IS NOT NULL
    ORDER BY name`) as any[];
  if (conditions.length) {
    items.push({ kind: "conditions", title: "Conditions on record", data: conditions.map((c) => ({ name: c.name, status: c.clinical_status ?? "unknown" })) });
  }

  const loincs = PANEL.flatMap((p) => p.loinc);
  const rows = (await sql`
    SELECT analyte_key, loinc_code, test_name, value_num, value_text, unit, ref_low, ref_high, ref_text, flag, effective_date::text AS date
    FROM agent.v_lab_results
    WHERE possible_duplicate_of IS NULL
      AND (analyte_key IN ${sql(PANEL.map((p) => p.key))} OR loinc_code IN ${sql(loincs)}
           OR test_name ~* ${"a1c|glucose|ldl|hdl|triglycer|cholesterol|apolipoprotein|lipoprotein|gfr|glomerular|creatinine|potassium|sodium|alanine|aspartate|\\malt\\M|\\mast\\M|bilirubin|creatine kinase|\\mcpk\\M|\\mtsh\\M|thyroid stim|uric|urate"})
    ORDER BY effective_date DESC NULLS LAST`) as any[];
  for (const p of PANEL) {
    const mine = rows.filter((r) => r.analyte_key === p.key || (r.loinc_code && p.loinc.includes(r.loinc_code)) || (!r.analyte_key && !r.loinc_code && p.names.test(r.test_name ?? "")));
    if (!mine.length) continue;
    const latest = mine[0];
    items.push({
      kind: "lab",
      title: p.title,
      data: {
        unit: latest.unit,
        normal_range: range(latest),
        results: mine.slice(0, PER_LAB).map((r) => ({ date: r.date, value: r.value_num === null ? r.value_text : Number(r.value_num), flag: r.flag }))
      }
    });
  }

  const vitals = (await sql`
    SELECT vital, value_num, unit, effective_date::text AS date
    FROM agent.v_vitals WHERE vital IN ('systolic_bp', 'diastolic_bp', 'body_weight', 'bmi') AND value_num IS NOT NULL
    ORDER BY effective_at DESC NULLS LAST LIMIT 200`) as any[];
  const series = (v: string) => vitals.filter((r) => r.vital === v);
  const sys = series("systolic_bp");
  const dia = series("diastolic_bp");
  if (sys.length) {
    items.push({
      kind: "vital",
      title: "Blood pressure",
      data: sys.slice(0, 5).map((s) => ({ date: s.date, systolic: Number(s.value_num), diastolic: dia.find((d) => d.date === s.date)?.value_num ? Number(dia.find((d) => d.date === s.date).value_num) : null }))
    });
  }
  for (const [v, title] of [["body_weight", "Weight"], ["bmi", "BMI"]] as const) {
    const s = series(v);
    if (s.length) items.push({ kind: "vital", title, data: s.slice(0, 5).map((r) => ({ date: r.date, value: Number(r.value_num), unit: r.unit })) });
  }

  const family = (await sql`SELECT relationship, condition, onset_age FROM agent.v_family_history WHERE condition IS NOT NULL`) as any[];
  if (family.length) items.push({ kind: "family_history", title: "Family history", data: family.map((f) => ({ relative: f.relationship, condition: f.condition, onset_age: f.onset_age })) });

  return items.map((it, i) => ({ id: `H${i + 1}`, ...it }));
}

function range(r: any): string | null {
  if (r.ref_text) return r.ref_text;
  if (r.ref_low !== null && r.ref_high !== null) return `${Number(r.ref_low)}–${Number(r.ref_high)}`;
  if (r.ref_low !== null) return `above ${Number(r.ref_low)}`;
  if (r.ref_high !== null) return `below ${Number(r.ref_high)}`;
  return null;
}
