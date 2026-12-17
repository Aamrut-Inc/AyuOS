import type { SQL } from "bun";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normName, pgTextArray } from "./names";

// Loads interaction reference data into the meds schema. Each loader replaces
// its own source's rows in one transaction, so a reload never leaves a mix.
//
//   BNF      extract/bnf/.data/*.jsonl, written by extract_interactions.py
//   DDInter  extract/ddinter/.data/ddinter_downloads_code_*.csv
//            (columns: DDInterID_A, Drug_A, DDInterID_B, Drug_B, Level)

interface BnfEntity {
  type: "drug" | "class";
  name: string;
  members: string[];
}
interface BnfBullet {
  kind: "interaction" | "note";
  entry: string;
  page: number;
  text: string;
  effect: string;
  action: string | null;
  severity: string | null;
  evidence: string | null;
  entities: BnfEntity[];
}
interface BnfEntry {
  entry: string;
  redirect: string | null;
  tables: number[];
}
interface BnfTable {
  table: number;
  title: string;
  intro: string;
  page: number;
  members: string[];
}

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as T);
}

// "colistemethate (particularly intravenous)" -> "colistemethate"
function memberName(raw: string): string {
  return normName(raw.replace(/\(.*?\)/g, ""));
}

export async function loadBnf(sql: SQL, dir: string, title = "BNF"): Promise<Record<string, number>> {
  const bullets = readJsonl<BnfBullet>(join(dir, "interactions.jsonl"));
  const entries = readJsonl<BnfEntry>(join(dir, "entries.jsonl"));
  const tables = readJsonl<BnfTable>(join(dir, "tables.jsonl"));

  // Class membership: "Ibuprofen -> see NSAIDs" plus "nsaids (ibuprofen, …)"
  // lists inside statements.
  const members = new Set<string>();
  for (const e of entries) {
    if (e.redirect && !/^table\b/i.test(e.redirect)) members.add(`${normName(e.redirect)}\t${normName(e.entry)}`);
  }
  for (const b of bullets) {
    for (const ent of b.entities) {
      if (ent.type !== "class") continue;
      for (const m of ent.members) members.add(`${normName(ent.name)}\t${memberName(m)}`);
    }
  }

  const seen = new Set<string>();
  const interactions = bullets.filter((b) => {
    if (b.kind !== "interaction" || b.entities.length < 2) return false;
    if (seen.has(b.text)) return false;
    seen.add(b.text);
    return true;
  });
  const notes = bullets.filter((b) => b.kind === "note");

  await sql.begin(async (tx) => {
    await tx`DELETE FROM meds.sources WHERE source = 'bnf'`;
    await tx`INSERT INTO meds.sources (source, title, detail) VALUES ('bnf', ${title}, ${JSON.stringify({ statements: interactions.length })}::text::jsonb)`;
    for (const chunk of chunks(interactions, 500)) {
      const rows = chunk.map((b) => ({ source: "bnf", text: b.text, effect: b.effect, action: b.action, severity: b.severity, evidence: b.evidence, page: b.page }));
      const ids = (await tx`INSERT INTO meds.interactions ${tx(rows)} RETURNING id`) as { id: number }[];
      const ents = chunk.flatMap((b, i) =>
        b.entities.map((e, position) => ({
          interaction_id: ids[i]!.id,
          position,
          kind: e.type,
          name: normName(e.name),
          members: pgTextArray(e.members.map(memberName))
        }))
      );
      if (ents.length) await tx`INSERT INTO meds.interaction_entities ${tx(ents)}`;
    }
    const memberRows = [...members].map((m) => {
      const [class_name, member] = m.split("\t");
      return { source: "bnf", class_name, member };
    }).filter((r) => r.class_name && r.member && r.class_name !== r.member);
    for (const chunk of chunks(memberRows, 1000)) await tx`INSERT INTO meds.class_members ${tx(chunk)} ON CONFLICT DO NOTHING`;
    for (const t of tables) {
      await tx`INSERT INTO meds.effect_tables (source, table_no, title, intro, page) VALUES ('bnf', ${t.table}, ${t.title}, ${cleanIntro(t.intro)}, ${t.page})`;
      const rows = [...new Set(t.members.map(memberName))].map((member) => ({ source: "bnf", table_no: t.table, member }));
      if (rows.length) await tx`INSERT INTO meds.effect_table_members ${tx(rows)} ON CONFLICT DO NOTHING`;
    }
    for (const [table_no, linked_no] of tableLinks(tables)) {
      await tx`INSERT INTO meds.effect_table_links (source, table_no, linked_no) VALUES ('bnf', ${table_no}, ${linked_no}) ON CONFLICT DO NOTHING`;
    }
    const noteRows = [...new Map(notes.map((n) => [`${normName(n.entry)}\t${n.text}`, { source: "bnf", entry: normName(n.entry), text: n.text, page: n.page }])).values()];
    for (const chunk of chunks(noteRows, 500)) await tx`INSERT INTO meds.notes ${tx(chunk)} ON CONFLICT DO NOTHING`;
  });
  return { statements: interactions.length, class_members: members.size, tables: tables.length, notes: notes.length };
}

// The running header ("Interactions | Appendix 1") sometimes lands in the text.
function cleanIntro(intro: string): string | null {
  const text = intro.replace(/\s*Interactions\s*\|\s*Appendix 1\s*/g, " ").replace(/\s+/g, " ").trim();
  return text || null;
}

// "(see table of drugs with antiplatelet effects)" -> the table with that title.
export function tableLinks(tables: { table: number; title: string; intro: string }[]): [number, number][] {
  const links: [number, number][] = [];
  for (const t of tables) {
    for (const m of (t.intro ?? "").matchAll(/see table of ([^)]+)\)/gi)) {
      const wanted = normName(m[1]!);
      const target = tables.find((o) => o.table !== t.table && normName(o.title).includes(wanted.replace(/^drugs (with|that) /, "")));
      if (target) links.push([t.table, target.table], [target.table, t.table]);
    }
  }
  return [...new Map(links.map((l) => [l.join(":"), l])).values()];
}

const DDINTER_LEVEL: Record<string, string> = { major: "Severe", moderate: "Moderate", minor: "Mild", unknown: "Unknown" };

export function parseDdinterCsv(text: string): { a: string; b: string; severity: string }[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const header = lines.shift()?.split(",").map((h) => h.trim()) ?? [];
  const ia = header.indexOf("Drug_A");
  const ib = header.indexOf("Drug_B");
  const il = header.indexOf("Level");
  if (ia < 0 || ib < 0 || il < 0) throw new Error(`Unexpected DDInter header: ${header.join(",")}`);
  const out: { a: string; b: string; severity: string }[] = [];
  for (const line of lines) {
    const cells = splitCsvLine(line);
    const a = normName(cells[ia] ?? "");
    const b = normName(cells[ib] ?? "");
    const severity = DDINTER_LEVEL[(cells[il] ?? "").trim().toLowerCase()];
    if (a && b && severity) out.push({ a, b, severity });
  }
  return out;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export async function loadDdinter(sql: SQL, dir: string, title = "DDInter 2.0"): Promise<Record<string, number>> {
  const files = readdirSync(dir).filter((f) => /^ddinter_downloads_code_[A-Z]\.csv$/.test(f)).sort();
  if (!files.length) throw new Error(`No DDInter CSV files in ${dir}`);
  // The same pair appears in several ATC files; keep one, the most severe.
  const rank: Record<string, number> = { Severe: 3, Moderate: 2, Mild: 1, Unknown: 0 };
  const pairs = new Map<string, { a: string; b: string; severity: string }>();
  for (const f of files) {
    for (const p of parseDdinterCsv(readFileSync(join(dir, f), "utf8"))) {
      const [a, b] = p.a < p.b ? [p.a, p.b] : [p.b, p.a];
      const key = `${a}\t${b}`;
      const prev = pairs.get(key);
      if (!prev || rank[p.severity]! > rank[prev.severity]!) pairs.set(key, { a, b, severity: p.severity });
    }
  }
  const rows = [...pairs.values()];
  await sql.begin(async (tx) => {
    await tx`DELETE FROM meds.sources WHERE source = 'ddinter'`;
    await tx`INSERT INTO meds.sources (source, title, detail) VALUES ('ddinter', ${title}, ${JSON.stringify({ pairs: rows.length, files })}::text::jsonb)`;
    for (const chunk of chunks(rows, 1000)) {
      const ids = (await tx`INSERT INTO meds.interactions ${tx(chunk.map((p) => ({ source: "ddinter", text: `${p.a} + ${p.b}`, severity: p.severity })))} RETURNING id`) as { id: number }[];
      const ents = chunk.flatMap((p, i) => [
        { interaction_id: ids[i]!.id, position: 0, kind: "drug", name: p.a, members: "{}" },
        { interaction_id: ids[i]!.id, position: 1, kind: "drug", name: p.b, members: "{}" }
      ]);
      await tx`INSERT INTO meds.interaction_entities ${tx(ents)}`;
    }
  });
  return { pairs: rows.length, files: files.length };
}

export function defaultDataDirs(root: string): { bnf: string | null; ddinter: string | null } {
  const bnf = join(root, "extract/bnf/.data");
  const ddinter = join(root, "extract/ddinter/.data");
  return {
    bnf: existsSync(join(bnf, "interactions.jsonl")) ? bnf : null,
    ddinter: existsSync(ddinter) && readdirSync(ddinter).some((f) => f.endsWith(".csv")) ? ddinter : null
  };
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
