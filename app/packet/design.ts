import { z } from "zod/v4";
import { CHART_OPTIONS, type AiBundle } from "./bundle";
import { checkWriting, type CheckResult, type WrittenItem } from "./numbercheck";

// What the AI returns for a packet: the charts it designed, the measures for
// the summary table, and all the text. Code checks the designs (real
// measures, enough data, allowed options) and every number in the text before
// anything is drawn. Pure functions, tested in design.test.ts.

const Item = z.object({ text: z.string().min(1).max(400), refs: z.array(z.string()) });
export const ChartSpec = z.object({
  id: z.string(),
  title: z.string().min(1).max(90),
  measures: z.array(z.string()).min(1).max(2),
  kind: z.enum(["daily_trend", "weekly_bars"]),
  span_days: z.number(),
  average_days: z.number(),
  show_normal_range: z.boolean(),
  caption: z.string().min(1).max(300)
});
export const PacketOutput = z.object({
  charts: z.array(ChartSpec).min(1).max(5),
  summary_measures: z.array(z.string()).min(1).max(14),
  key_findings: z.array(Item).min(1).max(6),
  flag_notes: z.array(z.object({ id: z.string(), text: z.string().min(1).max(400), refs: z.array(z.string()) })),
  questions: z.array(Item).min(1).max(8)
});
export type ChartSpec = z.infer<typeof ChartSpec>;
export type PacketText = z.infer<typeof PacketOutput>;

export const measureId = (ref: string) => ref.replace(/^metric:/, "");

// days(measure, span): days with data in the last `span` days.
export function checkDesign(v: PacketText, bundle: AiBundle, days: (measure: string, span: number) => number): CheckResult {
  const problems: string[] = [];
  const known = new Map(bundle.measures.map((m) => [measureId(m.id), m]));
  const unitOf = (id: string) => known.get(id)?.last_90_days_average?.replace(/^[-+\d,.\s]+/, "").trim() ?? null;

  if (v.charts.length < 3 || v.charts.length > 4) problems.push(`charts: give 3 to 4 charts, not ${v.charts.length}`);
  const seen = new Set<string>();
  for (const c of v.charts) {
    if (seen.has(c.id)) problems.push(`chart id ${c.id} is used twice`);
    seen.add(c.id);
    if (!CHART_OPTIONS.span_days.includes(c.span_days)) problems.push(`${c.id}: span_days must be one of ${CHART_OPTIONS.span_days.join(", ")}`);
    if (!CHART_OPTIONS.average_days.includes(c.average_days)) problems.push(`${c.id}: average_days must be one of ${CHART_OPTIONS.average_days.join(", ")}`);
    if (c.kind === "weekly_bars" && c.measures.length > 1) problems.push(`${c.id}: weekly_bars takes 1 measure`);
    for (const ref of c.measures) {
      const id = measureId(ref);
      if (!known.has(id)) {
        problems.push(`${c.id}: measure ${ref} is not in the data`);
        continue;
      }
      const n = days(id, c.span_days);
      if (n < CHART_OPTIONS.min_days_with_data) problems.push(`${c.id}: ${ref} has only ${n} days of data in the last ${c.span_days} days (need ${CHART_OPTIONS.min_days_with_data})`);
    }
    if (c.measures.length === 2 && unitOf(measureId(c.measures[0])) !== unitOf(measureId(c.measures[1]))) {
      problems.push(`${c.id}: the two measures have different units`);
    }
  }
  for (const ref of v.summary_measures) if (!known.has(measureId(ref))) problems.push(`summary_measures: ${ref} is not in the data`);
  for (const f of bundle.flags) if (!v.flag_notes.some((n) => n.id === f.id)) problems.push(`no flag_notes entry for ${f.id}`);
  for (const n of v.flag_notes) if (!bundle.flags.some((f) => f.id === n.id)) problems.push(`flag_notes id ${n.id} is not a flag`);
  return { ok: problems.length === 0, problems, numbersChecked: 0 };
}

// Design check plus the number check over every piece of text.
export function checkPacket(v: PacketText, bundle: AiBundle, days: (measure: string, span: number) => number): CheckResult {
  const design = checkDesign(v, bundle, days);
  const items: WrittenItem[] = [
    ...v.key_findings,
    ...v.flag_notes,
    ...v.questions,
    ...v.charts.map((c) => ({ text: `${c.title} ${c.caption}`, refs: c.measures }))
  ];
  const numbers = checkWriting(items, bundle);
  const problems = [...design.problems, ...numbers.problems];
  return { ok: problems.length === 0, problems, numbersChecked: numbers.numbersChecked };
}
