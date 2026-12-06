import { loadPostgresConfig } from "../load/config";
import { ensureDatabase } from "../load/database";
import { runMigrations } from "../load/migrate";
import { importLibreCsv } from "../extract/libre/import";
import { localUserId } from "../extract/wearables/providers";
import { isValidTimeZone, systemTimeZone } from "../agent/context/timezone";

// bun run cli/import-libre.ts <LibreView export.csv> [--zone <IANA zone>]
// --zone: the zone the phone was set to; default this Mac's.
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const zoneAt = args.indexOf("--zone");
  const zone = zoneAt === -1 ? systemTimeZone() : args.splice(zoneAt, 2)[1];
  const path = args[0];
  if (!path) throw new Error("Usage: bun run cli/import-libre.ts <LibreView export.csv> [--zone Asia/Kolkata]");
  if (!zone || !isValidTimeZone(zone)) throw new Error(`Unknown time zone: ${zone}`);
  await ensureDatabase();
  const config = loadPostgresConfig();
  await runMigrations(config, false);
  const result = await importLibreCsv(await Bun.file(path).text(), localUserId(), config, zone);
  console.log(`Stored ${result.stored} reading(s), ${result.first} to ${result.last} (${zone} time, ${result.dateOrder} dates).`);
  if (result.badTimestamps) console.log(`Skipped ${result.badTimestamps} row(s) with an unreadable timestamp.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
