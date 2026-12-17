import type { SQL } from "bun";

// The medicine trial log: medicines the person tried and how it went, which
// hospital records don't hold ("Zepbound 2.5 mg, 4 weeks, tired").

export interface Trial {
  id: number;
  medicine: string;
  dose: string | null;
  started_on: string | null;
  stopped_on: string | null;
  worked: "yes" | "partly" | "no" | "unsure" | null;
  side_effects: string | null;
  notes: string | null;
}

export const WORKED = ["yes", "partly", "no", "unsure"] as const;

export async function listTrials(sql: SQL): Promise<Trial[]> {
  return (await sql`
    SELECT id::int AS id, medicine, dose, started_on::text AS started_on, stopped_on::text AS stopped_on, worked, side_effects, notes
    FROM meds.trial_log ORDER BY coalesce(started_on, created_at::date) DESC, id DESC`) as Trial[];
}

export function parseTrialForm(form: FormData): { ok: true; trial: Omit<Trial, "id"> } | { ok: false; error: string } {
  const text = (k: string, max = 500) => {
    const v = String(form.get(k) ?? "").trim();
    return v ? v.slice(0, max) : null;
  };
  const date = (k: string) => {
    const v = text(k, 10);
    return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
  };
  const medicine = text("medicine", 200);
  if (!medicine) return { ok: false, error: "Enter the medicine's name." };
  const started_on = date("started_on");
  const stopped_on = date("stopped_on");
  if (started_on && stopped_on && stopped_on < started_on) return { ok: false, error: "The stop date is before the start date." };
  const w = text("worked", 10);
  const worked = (WORKED as readonly string[]).includes(w ?? "") ? (w as Trial["worked"]) : null;
  return { ok: true, trial: { medicine, dose: text("dose", 100), started_on, stopped_on, worked, side_effects: text("side_effects", 1000), notes: text("notes", 1000) } };
}

export async function addTrial(sql: SQL, t: Omit<Trial, "id">): Promise<void> {
  await sql`
    INSERT INTO meds.trial_log (medicine, dose, started_on, stopped_on, worked, side_effects, notes)
    VALUES (${t.medicine}, ${t.dose}, ${t.started_on}, ${t.stopped_on}, ${t.worked}, ${t.side_effects}, ${t.notes})`;
}

export async function deleteTrial(sql: SQL, id: number): Promise<void> {
  await sql`DELETE FROM meds.trial_log WHERE id = ${id}`;
}
