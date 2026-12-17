import type { SQL } from "bun";
import { nameVariants, normName, pgTextArray } from "./names";

// Interaction lookup over whatever sources are loaded (BNF, DDInter).
//
// A statement names two or more drugs or drug classes. It applies to a pair
// of ingredients (x, y) when two different entities match them:
//   - a drug entity matches x when its name is one of x's spellings;
//   - a class entity with a member list ("antiepileptics (phenytoin)")
//     matches x only when x is in that list;
//   - a class entity without one ("ACE inhibitors") matches x when x belongs
//     to the class (meds.class_members, from BNF redirects and member lists).
// BNF shared-effect tables add a second kind of result: x and y both in, say,
// "drugs that increase serum potassium" add to the same risk.

export type Severity = "Severe" | "Moderate" | "Mild" | "Unknown";

export interface InteractionResult {
  source: string; // 'bnf' | 'ddinter'
  kind: "statement" | "shared_effect";
  a: string; // ingredient (as asked)
  b: string;
  severity: Severity | null;
  evidence: string | null;
  effect: string | null;
  action: string | null;
  text: string;
  page: number | null;
  table: { no: number; title: string; intro: string | null } | null;
}

export interface IngredientProfile {
  ingredient: string;
  names: string[]; // spellings
  classes: string[]; // classes it belongs to
  known: boolean; // appears in any loaded source
}

interface EntityRow {
  interaction_id: number;
  position: number;
  kind: "drug" | "class";
  name: string;
  members: string[];
}

export async function profileIngredient(sql: SQL, ingredient: string): Promise<IngredientProfile> {
  const names = nameVariants(ingredient);
  const classRows = (await sql`SELECT DISTINCT class_name FROM meds.class_members WHERE member IN ${sql(names)}`) as { class_name: string }[];
  const classes = classRows.map((r) => r.class_name);
  const all = [...new Set([...names, ...classes])];
  const [hit] = await sql`
    SELECT (
      EXISTS (SELECT 1 FROM meds.interaction_entities WHERE name IN ${sql(all)} OR members && ${pgTextArray(names)}::text[])
      OR EXISTS (SELECT 1 FROM meds.effect_table_members WHERE member IN ${sql(names)})
    ) AS known`;
  return { ingredient: normName(ingredient), names, classes, known: Boolean(hit?.known) };
}

function entityMatches(e: EntityRow, p: IngredientProfile): boolean {
  if (e.kind === "class" && e.members.length) return e.members.some((m) => p.names.includes(m));
  return p.names.includes(e.name) || p.classes.includes(e.name);
}

async function candidateEntities(sql: SQL, p: IngredientProfile): Promise<EntityRow[]> {
  const all = [...new Set([...p.names, ...p.classes])];
  return (await sql`
    SELECT interaction_id::int AS interaction_id, position, kind, name, members
    FROM meds.interaction_entities
    WHERE name IN ${sql(all)} OR members && ${pgTextArray(p.names)}::text[]
  `) as EntityRow[];
}

// Statements and shared effects between ingredient x and ingredient y.
export async function interactionsBetween(sql: SQL, x: IngredientProfile, y: IngredientProfile): Promise<InteractionResult[]> {
  if (x.names.some((n) => y.names.includes(n))) return [];
  const [ex, ey] = await Promise.all([candidateEntities(sql, x), candidateEntities(sql, y)]);
  const idsX = new Set(ex.filter((e) => entityMatches(e, x)).map((e) => e.interaction_id));
  const ids = [...new Set(ey.filter((e) => entityMatches(e, y) && idsX.has(e.interaction_id)).map((e) => e.interaction_id))];

  const results: InteractionResult[] = [];
  if (ids.length) {
    const ents = (await sql`
      SELECT interaction_id::int AS interaction_id, position, kind, name, members
      FROM meds.interaction_entities WHERE interaction_id IN ${sql(ids)}`) as EntityRow[];
    const byId = new Map<number, EntityRow[]>();
    for (const e of ents) byId.set(e.interaction_id, [...(byId.get(e.interaction_id) ?? []), e]);
    const rows = (await sql`
      SELECT id::int AS id, source, text, effect, action, severity, evidence, page
      FROM meds.interactions WHERE id IN ${sql(ids)}`) as any[];
    for (const r of rows) {
      const list = byId.get(r.id) ?? [];
      // Two different entities: one for x, one for y.
      const ok = list.some((ea) => entityMatches(ea, x) && list.some((eb) => eb.position !== ea.position && entityMatches(eb, y)));
      if (!ok) continue;
      results.push({
        source: r.source, kind: "statement", a: x.ingredient, b: y.ingredient,
        severity: r.severity, evidence: r.evidence, effect: r.effect, action: r.action, text: r.text, page: r.page, table: null
      });
    }
  }

  // Same table, or two tables whose text links them (anticoagulant +
  // antiplatelet: bleeding). Reported as the x-side table.
  const tables = (await sql`
    WITH tx AS (SELECT source, table_no FROM meds.effect_table_members WHERE member IN ${sql(x.names)}),
         ty AS (SELECT source, table_no FROM meds.effect_table_members WHERE member IN ${sql(y.names)})
    SELECT DISTINCT t.source, t.table_no, t.title, t.intro, t.page, NULL::int AS linked_no, NULL::text AS linked_title
    FROM meds.effect_tables t JOIN tx USING (source, table_no) JOIN ty USING (source, table_no)
    UNION
    SELECT DISTINCT t.source, t.table_no, t.title, t.intro, t.page, l.linked_no, lt.title
    FROM meds.effect_tables t JOIN tx USING (source, table_no)
    JOIN meds.effect_table_links l ON l.source = t.source AND l.table_no = t.table_no
    JOIN ty ON ty.source = l.source AND ty.table_no = l.linked_no
    JOIN meds.effect_tables lt ON lt.source = l.source AND lt.table_no = l.linked_no
    WHERE NOT EXISTS (SELECT 1 FROM tx tx2 JOIN ty ty2 USING (source, table_no) WHERE tx2.table_no = l.linked_no)
    ORDER BY table_no`) as any[];
  for (const t of tables) {
    const title = t.linked_no ? `${t.title} + ${lowerFirst(t.linked_title)}` : t.title;
    results.push({
      source: t.source, kind: "shared_effect", a: x.ingredient, b: y.ingredient,
      severity: null, evidence: null, effect: title, action: null,
      text: t.intro ?? t.title, page: t.page, table: { no: t.table_no, title, intro: t.intro }
    });
  }
  return sortResults(dedupeStatements(results));
}

function lowerFirst(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}

// BNF prints each interaction under both parties, often worded differently
// ("Clarithromycin … statins (simvastatin)" / "Macrolides (clarithromycin)
// … simvastatin"). One per source, severity, evidence and action is kept.
function dedupeStatements(list: InteractionResult[]): InteractionResult[] {
  const seen = new Set<string>();
  return list.filter((r) => {
    if (r.kind !== "statement") return true;
    const key = [r.source, r.severity, r.evidence, (r.action ?? "").toLowerCase()].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const RANK: Record<string, number> = { Severe: 0, Moderate: 1, Mild: 2, Unknown: 3 };

export function sortResults(list: InteractionResult[]): InteractionResult[] {
  return [...list].sort((p, q) =>
    (p.kind === q.kind ? 0 : p.kind === "statement" ? -1 : 1) ||
    (RANK[p.severity ?? "Unknown"]! - RANK[q.severity ?? "Unknown"]!) ||
    (p.source === q.source ? 0 : p.source === "bnf" ? -1 : 1)
  );
}

// General notes printed under the ingredient's entry or its class.
export async function notesFor(sql: SQL, p: IngredientProfile): Promise<{ source: string; text: string; page: number | null }[]> {
  const all = [...new Set([...p.names, ...p.classes])];
  return (await sql`SELECT source, text, page FROM meds.notes WHERE entry IN ${sql(all)} ORDER BY page`) as any[];
}

// Which BNF shared-effect tables an ingredient is in (used by the personal
// checks: nephrotoxic, hepatotoxic, lowers blood pressure, raises potassium…).
export async function effectTablesFor(sql: SQL, p: IngredientProfile): Promise<{ no: number; title: string; intro: string | null; page: number | null }[]> {
  return (await sql`
    SELECT DISTINCT t.table_no AS no, t.title, t.intro, t.page
    FROM meds.effect_tables t JOIN meds.effect_table_members m ON m.source = t.source AND m.table_no = t.table_no
    WHERE m.member IN ${sql(p.names)} ORDER BY t.table_no`) as any[];
}

export async function loadedSources(sql: SQL): Promise<{ source: string; title: string; loaded_at: string }[]> {
  return (await sql`SELECT source, title, loaded_at::text AS loaded_at FROM meds.sources ORDER BY source`) as any[];
}
