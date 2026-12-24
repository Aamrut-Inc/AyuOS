import { describe, expect, test } from "bun:test";
import type { AiBundle } from "./bundle";
import { checkPacket, type PacketText } from "./design";

const bundle = {
  doctor: "Cardiologist",
  reason_for_visit: { id: "reason", text: "check-up" },
  measures: [
    { id: "metric:oura:sleep_lowest_heart_rate", last_90_days_average: "66 bpm", previous_90_days_average: "60 bpm" },
    { id: "metric:oura:sleep_average_heart_rate", last_90_days_average: "84 bpm", previous_90_days_average: "80 bpm" },
    { id: "metric:oura:steps", last_90_days_average: "8,240 steps", previous_90_days_average: "9,630 steps" },
    { id: "metric:oura:oxygen_saturation", last_90_days_average: "96.4%", previous_90_days_average: "96.4%" },
    { id: "metric:libre:cgm_glucose", last_90_days_average: "104 mg/dL", previous_90_days_average: null }
  ],
  flags: [{ id: "flag:oura:sleep_lowest_heart_rate", measure: "metric:oura:sleep_lowest_heart_rate", test: "RHR", kinds: ["changed"], facts: "Average 66 bpm, up from 60 bpm" }],
  chart_options: { span_days: [90, 180, 365], average_days: [7, 14, 30] }
} as unknown as AiBundle;

const days = (m: string) => (m === "libre:cgm_glucose" ? 3 : 150);

function good(): PacketText {
  return {
    charts: [
      { id: "chart:1", title: "Heart rate in sleep", measures: ["metric:oura:sleep_lowest_heart_rate", "metric:oura:sleep_average_heart_rate"], kind: "daily_trend", span_days: 180, average_days: 7, show_normal_range: false, caption: "Lowest rose to 66 bpm from 60 bpm." },
      { id: "chart:2", title: "Steps", measures: ["metric:oura:steps"], kind: "weekly_bars", span_days: 180, average_days: 7, show_normal_range: false, caption: "Fewer steps." },
      { id: "chart:3", title: "Blood oxygen", measures: ["metric:oura:oxygen_saturation"], kind: "daily_trend", span_days: 365, average_days: 14, show_normal_range: true, caption: "Steady at 96.4%." }
    ],
    summary_measures: ["metric:oura:steps"],
    key_findings: [{ text: "Resting heart rate rose to 66 bpm.", refs: ["flag:oura:sleep_lowest_heart_rate"] }],
    flag_notes: [{ id: "flag:oura:sleep_lowest_heart_rate", text: "Up from 60 bpm.", refs: [] }],
    questions: [{ text: "Should I worry?", refs: ["reason"] }]
  };
}

describe("checkPacket", () => {
  test("a valid design and text pass", () => {
    const r = checkPacket(good(), bundle, days);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });

  test("unknown measures, too little data, bad options and mixed units are caught", () => {
    const v = good();
    v.charts[0].measures = ["metric:oura:sleep_lowest_heart_rate", "metric:oura:steps"]; // bpm + steps
    v.charts[1].measures = ["metric:oura:made_up"];
    v.charts[2] = { ...v.charts[2], measures: ["metric:libre:cgm_glucose"], span_days: 60, average_days: 3 };
    const p = checkPacket(v, bundle, days).problems.join("\n");
    expect(p).toContain("different units");
    expect(p).toContain("made_up is not in the data");
    expect(p).toContain("only 3 days");
    expect(p).toContain("span_days must be");
    expect(p).toContain("average_days must be");
  });

  test("chart count, missing flag notes and weekly bars with 2 measures", () => {
    const v = good();
    v.charts = v.charts.slice(0, 2);
    v.charts[1].measures.push("metric:oura:oxygen_saturation");
    v.flag_notes = [];
    const p = checkPacket(v, bundle, days).problems.join("\n");
    expect(p).toContain("3 to 4 charts");
    expect(p).toContain("weekly_bars takes 1 measure");
    expect(p).toContain("no flag_notes entry");
  });

  test("numbers in chart captions are checked too", () => {
    const v = good();
    v.charts[0].caption = "Rose by 6 bpm.";
    expect(checkPacket(v, bundle, days).problems.join("\n")).toContain('"6"');
  });
});
