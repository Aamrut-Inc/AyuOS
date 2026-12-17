// Loads medication interaction sources into the database.
//
//   bun run cli/load-meds-sources.ts            # every source whose files exist
//   bun run cli/load-meds-sources.ts bnf        # just one
//   bun run cli/load-meds-sources.ts ddinter
//
// BNF files come from extract/bnf/extract_interactions.py; DDInter CSVs are
// downloaded into extract/ddinter/.data. Both folders are kept out of git.
import { join } from "node:path";
import { SQL } from "bun";
import { loadPostgresConfig } from "../load/config";
import { runMigrations } from "../load/migrate";
import { defaultDataDirs, loadBnf, loadDdinter } from "../app/meds/sources";

const root = join(import.meta.dir, "..");
const only = process.argv[2];
const config = loadPostgresConfig();
await runMigrations(config, false);
const sql = new SQL(config.connectionString);
const dirs = defaultDataDirs(root);
try {
  if ((!only || only === "bnf") && dirs.bnf) {
    console.log("bnf:", await loadBnf(sql, dirs.bnf, "BNF 82 (September 2021)"));
  } else if (only === "bnf") {
    console.log("bnf: no extracted files (run extract/bnf/extract_interactions.py first)");
  }
  if ((!only || only === "ddinter") && dirs.ddinter) {
    console.log("ddinter:", await loadDdinter(sql, dirs.ddinter, "DDInter 2.0 (May 2024)"));
  } else if (only === "ddinter") {
    console.log("ddinter: no CSV files in extract/ddinter/.data");
  }
} finally {
  await sql.close();
}
