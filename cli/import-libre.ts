import { loadPostgresConfig } from "../load/config";
import { ensureDatabase } from "../load/database";
import { runMigrations } from "../load/migrate";
import { importLibreCsv } from "../extract/libre/import";
import { localUserId } from "../extract/wearables/providers";

// bun run cli/import-libre.ts <LibreView export.csv>
async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: bun run cli/import-libre.ts <LibreView export.csv>");
  await ensureDatabase();
  const config = loadPostgresConfig();
  await runMigrations(config, false);
  const result = await importLibreCsv(await Bun.file(path).text(), localUserId(), config);
  console.log(`Stored ${result.stored} reading(s), ${result.first} to ${result.last} (local time, ${result.dateOrder} dates).`);
  if (result.badTimestamps) console.log(`Skipped ${result.badTimestamps} row(s) with an unreadable timestamp.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
