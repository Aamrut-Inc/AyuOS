import type { SQL } from "bun";
import { z } from "zod/v4";
import { providerSchema } from "./gateway/index";
import type { PrivacyGuard, RedactionEvent } from "./gateway/privacy";
import { ModelError, RetryableModelError, textOf, type Message, type ModelAdapter, type ModelChoice } from "./gateway/types";
import { validateSql } from "./lanes/analysis/validator";
import { template } from "./prompts/index";

// Quick query: a question goes in, one model call writes one SELECT, code
// checks it and runs it as the read-only role, and the rows come back as a
// table. No planner, no Python, no verifier, no written answer.
//
// What leaves the Mac: the question (identifiers replaced), the view
// descriptions and the list of metrics on record. The rows never do: they
// go from Postgres straight to the page.

export const QUICK_ROW_LIMIT = 1000;
// Raw samples (v_readings) may span up to a year here, since the query
// aggregates in SQL; the read role's 15 s statement timeout still applies.
export const QUICK_READINGS_MAX_DAYS = 366;
const MAX_ATTEMPTS = 3;

const Output = z.object({
  sql: z.string(),
  // One line: what the table shows, and any assumption made.
  note: z.string()
});

export interface QuickResult {
  ok: boolean;
  sql: string;
  note: string;
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  error?: string;
  ms: { model: number; db: number; total: number };
  attempts: number;
  // Errors from earlier attempts the model then fixed (for the page's details).
  fixes: string[];
}

export interface QuickDeps {
  ro: SQL;
  guard: PrivacyGuard;
  adapter: ModelAdapter;
  model: ModelChoice;
  signal?: AbortSignal;
}

// What the model is told about the data: the views, and which metrics this
// person actually has (so it never guesses a metric_type).
export async function quickSystemPrompt(ro: SQL): Promise<string> {
  const [now] = await ro`SELECT agent.local_day(now())::text AS today, to_char(agent.local_ts(now()), 'HH24:MI') AS time, extract(isodow FROM agent.local_day(now()))::int AS dow`;
  const metrics = (await ro`
    SELECT metric_type, source_provider, unit_canonical, value_kind, first_day::text AS first_day, last_day::text AS last_day, days_with_data
    FROM agent.v_metric_catalog WHERE days_with_data > 0 ORDER BY source_provider, metric_type`) as any[];
  const nightly = (await ro`
    SELECT 'v_sleep_nights' AS view, provider, max(day)::text AS last_day, count(*)::int AS n FROM agent.v_sleep_nights GROUP BY provider
    UNION ALL
    SELECT 'v_recovery_daily', provider, max(day)::text, count(*)::int FROM agent.v_recovery_daily GROUP BY provider
    ORDER BY 1, 3 DESC`) as any[];
  const days = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const metricLines = metrics
    .map((m) => `${m.source_provider} | ${m.metric_type} | ${m.unit_canonical ?? ""} | ${m.value_kind} | ${m.first_day}..${m.last_day} | ${m.days_with_data}`)
    .join("\n");

  return `You write one PostgreSQL SELECT that answers a person's question about their own health data. Code runs it and shows the rows as a table. You never see the rows.

Today is ${days[now.dow]} ${now.today}, local time ${now.time}.

${template("schema_context")}

## Metrics on record (provider | metric_type | unit | kind | first..last day | days with data)
${metricLines || "(none)"}

## Nightly and daily views (view | provider | latest day | rows)
${nightly.map((r) => `${r.view} | ${r.provider} | ${r.last_day} | ${r.n}`).join("\n") || "(none)"}

## How to write the query
- One SELECT (WITH is fine). Only agent.v_* views. No semicolon.
- Do all the maths in SQL. Return the final numbers, not raw samples: a small table, usually under 50 rows.
- Name columns plainly with the unit, e.g. week_start, avg_glucose_mg_dl, time_in_range_pct, nights. Round with round(x::numeric, 1).
- Order rows by date, oldest first, when rows are periods.
- Use the metric_type and source_provider values exactly as listed above. Never mix providers in one number unless asked.
- If the person doesn't name a device, use the provider whose data for that metric is most recent (latest last day above), and say which in note.
- Write dates as literals worked out from today (e.g. '2026-11-09'), never current_date or now().
- Daily figures: agent.v_wearable_daily (mean/min/max/sum per local_day), v_sleep_nights, v_recovery_daily.
- Anything per sample (time in range, readings above or below a value, by hour of day): agent.v_readings.
  It must have metric_type = '<one metric>' and literal ts bounds on both sides, at most ${QUICK_READINGS_MAX_DAYS} days apart:
  ts >= 'YYYY-MM-DD' AND ts < 'YYYY-MM-DD'. Make those bounds one day wider than the period, then filter the period exactly with local_ts::date.
- "By hour" or "at what time" means hour of day (0-23) across the period, unless the person asks for specific dates.
- Weeks start on Monday: date_trunc('week', local_ts)::date or date_trunc('week', local_day)::date.
- Glucose time in range is 70 to 180 mg/dL inclusive, as a percent of readings.
- "Last N weeks" means the N most recent Monday-start weeks ending with the current one; "last N days" ends today.
- Count each sample once: filter samples in WHERE, aggregate with GROUP BY, and only then LEFT JOIN the result to a list of periods (if empty periods should show). Never join raw samples to overlapping date windows.
- Percentiles: percentile_cont(0.5) WITHIN GROUP (ORDER BY x) with GROUP BY, never with OVER.
- If the data can't answer the question, return sql "" and say why in note.

Example: "weekly average glucose and time in range for the last 2 weeks", today Sunday 2026-12-06:
SELECT date_trunc('week', local_ts)::date AS week_start,
       round(avg(value)::numeric, 1) AS avg_glucose_mg_dl,
       round(100.0 * avg((value BETWEEN 70 AND 180)::int), 1) AS time_in_range_pct,
       count(*) AS readings
FROM agent.v_readings
WHERE source_provider = 'dexcom' AND metric_type = 'cgm_glucose'
  AND ts >= '2026-11-22' AND ts < '2026-12-08'
  AND local_ts::date BETWEEN '2026-11-23' AND '2026-12-06'
GROUP BY 1 ORDER BY 1

Return JSON: {"sql": "...", "note": "one short line: what the table shows and any assumption"}.`;
}

function cleanSql(sql: string): string {
  return sql.trim().replace(/^```(?:sql)?\s*/i, "").replace(/```\s*$/, "").trim().replace(/;\s*$/, "");
}

// Runs an already-written query (also used when the person edits the SQL).
export async function runQuickSql(ro: SQL, rawSql: string): Promise<{ ok: true; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean; ms: number } | { ok: false; error: string; ms: number }> {
  const started = performance.now();
  const sql = cleanSql(rawSql);
  const check = validateSql(sql, { readingsMaxDays: QUICK_READINGS_MAX_DAYS });
  if (!check.ok) return { ok: false, error: check.error ?? "query not allowed", ms: 0 };
  try {
    const [row] = await ro.unsafe(`SELECT coalesce(json_agg(q), '[]'::json) AS rows FROM (SELECT * FROM (\n${sql}\n) q0 LIMIT ${QUICK_ROW_LIMIT + 1}) q`);
    const all = (typeof row.rows === "string" ? JSON.parse(row.rows) : row.rows) as Record<string, unknown>[];
    const rows = all.slice(0, QUICK_ROW_LIMIT);
    return { ok: true, columns: rows.length ? Object.keys(rows[0]!) : [], rows, truncated: all.length > QUICK_ROW_LIMIT, ms: Math.round(performance.now() - started) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: /statement timeout/i.test(message) ? "the query took longer than 15 seconds" : message, ms: Math.round(performance.now() - started) };
  }
}

export async function askQuickSql(deps: QuickDeps, question: string): Promise<QuickResult> {
  const started = performance.now();
  const events: RedactionEvent[] = [];
  const system = deps.guard.redactDeep(await quickSystemPrompt(deps.ro), events);
  const messages: Message[] = [{ role: "user", content: deps.guard.redactDeep(question, events) }];
  const schema = providerSchema(Output);
  let modelMs = 0;
  let dbMs = 0;
  let last: { sql: string; note: string; error: string } = { sql: "", note: "", error: "" };
  const fixes: string[] = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const t0 = performance.now();
    let text: string;
    try {
      const raw = await callOnce(deps, system, messages, schema);
      text = textOf(raw.content);
    } finally {
      modelMs += performance.now() - t0;
    }
    let out: z.infer<typeof Output>;
    try {
      out = Output.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")));
    } catch {
      last = { sql: "", note: "", error: "the model's reply wasn't valid JSON" };
      fixes.push(last.error);
      messages.push({ role: "assistant", content: text || "(empty)" }, { role: "user", content: 'Reply only with JSON: {"sql": "...", "note": "..."}' });
      continue;
    }
    const sql = cleanSql(out.sql);
    if (!sql) {
      return { ok: false, sql: "", note: out.note, columns: [], rows: [], truncated: false, error: out.note || "The question can't be answered from the data on record.", ms: ms(started, modelMs, dbMs), attempts: attempt, fixes };
    }
    const run = await runQuickSql(deps.ro, sql);
    dbMs += run.ms;
    if (run.ok) {
      return { ok: true, sql, note: out.note, columns: run.columns, rows: run.rows, truncated: run.truncated, ms: ms(started, modelMs, dbMs), attempts: attempt, fixes };
    }
    last = { sql, note: out.note, error: run.error };
    fixes.push(run.error);
    // Postgres's error text goes back to the model, identifiers replaced.
    messages.push(
      { role: "assistant", content: JSON.stringify(out) },
      { role: "user", content: deps.guard.redactDeep(`That query failed: ${run.error}\nFix it and reply with the corrected JSON.`, events) }
    );
  }
  return { ok: false, sql: last.sql, note: last.note, columns: [], rows: [], truncated: false, error: last.error, ms: ms(started, modelMs, dbMs), attempts: MAX_ATTEMPTS, fixes };
}

function ms(started: number, model: number, db: number) {
  return { model: Math.round(model), db: Math.round(db), total: Math.round(performance.now() - started) };
}

async function callOnce(deps: QuickDeps, system: string, messages: Message[], jsonSchema: Record<string, unknown>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await deps.adapter.call({
        model: deps.model.model,
        effort: deps.model.effort,
        system,
        messages,
        jsonSchema,
        maxTokens: 4000,
        timeoutMs: 60_000,
        signal: deps.signal,
        purpose: "quick_sql"
      });
    } catch (error) {
      if (!(error instanceof RetryableModelError) || attempt === 2) throw error instanceof Error ? error : new ModelError(String(error));
      await Bun.sleep(800);
    }
  }
}
