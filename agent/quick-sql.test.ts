import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { scriptedAdapter } from "./gateway/scripted";
import { PrivacyGuard } from "./gateway/privacy";
import { validateSql } from "./lanes/analysis/validator";
import { askQuickSql, runQuickSql } from "./quick-sql";

// No database: a stand-in for the read-only connection that answers the
// prompt's catalog queries and runs "queries" from a lookup.

function fakeRo(run: (sql: string) => unknown[] | Error): SQL & { ran: string[] } {
  const ran: string[] = [];
  const tag: any = async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (/local_day\(now\(\)\)/.test(text)) return [{ today: "2026-12-06", time: "10:00", dow: 7 }];
    if (/v_metric_catalog/.test(text)) return [{ metric_type: "cgm_glucose", source_provider: "dexcom", unit_canonical: "mg/dL", value_kind: "numeric", first_day: "2026-01-01", last_day: "2026-12-06", days_with_data: 300 }];
    return [];
  };
  tag.ran = ran;
  tag.unsafe = async (sql: string) => {
    ran.push(sql);
    const out = run(sql);
    if (out instanceof Error) throw out;
    return [{ rows: out }];
  };
  return tag;
}

const guard = new PrivacyGuard([{ kind: "name" as any, pattern: /Jane Example/gi }]);
const model = { provider: "scripted", model: "test-model", effort: "low" as const };

test("validator: quick queries may scan up to a year of samples, the analysis lane still 31 days", () => {
  const q = "SELECT avg(value) FROM agent.v_readings WHERE metric_type = 'cgm_glucose' AND ts >= '2026-01-01' AND ts < '2026-12-01'";
  expect(validateSql(q).ok).toBe(false);
  expect(validateSql(q, { readingsMaxDays: 366 }).ok).toBe(true);
});

test("runQuickSql refuses writes and tables outside the agent views without touching the database", async () => {
  const ro = fakeRo(() => []);
  for (const bad of ["DELETE FROM timeseries.readings", "SELECT * FROM timeseries.readings", "SELECT 1; SELECT 2", "SELECT pg_sleep(20)"]) {
    const r = await runQuickSql(ro, bad);
    expect(r.ok).toBe(false);
  }
  expect(ro.ran).toEqual([]);
});

test("a question becomes one query and a table; a failing query is fixed once from the error", async () => {
  let call = 0;
  const adapter = scriptedAdapter(() => {
    call++;
    return JSON.stringify(
      call === 1
        ? { sql: "SELECT week, avg(valu) AS avg FROM agent.v_wearable_daily GROUP BY 1", note: "first try" }
        : { sql: "SELECT local_day AS day, mean AS avg_glucose_mg_dl FROM agent.v_wearable_daily WHERE metric_type = 'cgm_glucose'", note: "daily means" }
    );
  });
  const ro = fakeRo((sql) => (/valu\)/.test(sql) ? new Error('column "valu" does not exist') : [{ day: "2026-12-05", avg_glucose_mg_dl: 121.4 }]));
  const r = await askQuickSql({ ro, guard, adapter, model }, "Jane Example's daily glucose");

  expect(r.ok).toBe(true);
  expect(r.attempts).toBe(2);
  expect(r.fixes).toEqual(['column "valu" does not exist']);
  expect(r.columns).toEqual(["day", "avg_glucose_mg_dl"]);
  expect(r.rows).toEqual([{ day: "2026-12-05", avg_glucose_mg_dl: 121.4 }]);

  // What left the Mac: the name was replaced, and no row value was ever sent.
  const sent = JSON.stringify(adapter.requests);
  expect(sent).not.toContain("Jane Example");
  expect(sent).not.toContain("121.4");
  expect(sent).toContain("cgm_glucose");
});

test("a question the data can't answer comes back as a note, not a query", async () => {
  const adapter = scriptedAdapter(() => JSON.stringify({ sql: "", note: "There is no blood pressure data on record." }));
  const ro = fakeRo(() => []);
  const r = await askQuickSql({ ro, guard, adapter, model }, "my blood pressure trend");
  expect(r.ok).toBe(false);
  expect(r.error).toContain("no blood pressure");
  expect(ro.ran).toEqual([]);
});
