import { describe, expect, test } from "bun:test";
import { allowedNumbers, bundleIds, checkWriting, numbersIn } from "./numbercheck";

const bundle = {
  period: { current: "16 Sep – 14 Dec 2026", previous: "18 Jun – 15 Sep 2026" },
  metrics: [
    { id: "metric:rhr", name: "Resting heart rate", current_average: 58.43, previous_average: 55.1, display: "58 bpm" },
    { id: "metric:sleep_hours", current_average: 6.2, display: "6 h 12 min" },
    { id: "metric:steps", current_average: 5840.4, display: "5,840" }
  ],
  flags: [{ id: "flag:sleep_hours", text: "Average 6 h 12 min over the last 90 days (range 7–9 h)" }],
  window_days: 90
};

describe("numbersIn", () => {
  test("reads integers, decimals, thousands, percents and pairs", () => {
    expect(numbersIn("5,840 steps, 96.1% and 144/90")).toEqual([5840, 96.1, 144, 90]);
  });
  test("ignores signs", () => {
    expect(numbersIn("−5 bpm")).toEqual([5]);
  });
});

describe("checkWriting", () => {
  test("accepts numbers copied from the bundle, rounded or from display text", () => {
    const r = checkWriting(
      [
        { text: "Resting heart rate averaged 58 bpm, up from 55.1 bpm.", refs: ["metric:rhr"] },
        { text: "Sleep averaged 6 h 12 min (range 7–9 h) over 90 days.", refs: ["flag:sleep_hours"] },
        { text: "Steps averaged 5,840 a day between 16 Sep and 14 Dec 2026.", refs: ["metric:steps"] },
        { text: "Heart rate was 58.4 bpm.", refs: [] }
      ],
      bundle
    );
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });

  test("catches a made-up number", () => {
    const r = checkWriting([{ text: "Resting heart rate averaged 61 bpm.", refs: ["metric:rhr"] }], bundle);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain('"61"');
  });

  test("catches a wrong date", () => {
    const r = checkWriting([{ text: "Since 3 Sep 2026 sleep fell.", refs: [] }], bundle);
    expect(r.ok).toBe(false);
  });

  test("catches a wrong year", () => {
    const r = checkWriting([{ text: "Since 16 Sep 2025 sleep fell.", refs: [] }], bundle);
    expect(r.ok).toBe(false);
  });

  test("catches a made-up reference", () => {
    const r = checkWriting([{ text: "Blood pressure was high.", refs: ["metric:bp"] }], bundle);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toContain("metric:bp");
  });

  test("a unit mix-up shows as a wrong number (hours written as minutes)", () => {
    const r = checkWriting([{ text: "Sleep averaged 372 minutes.", refs: [] }], bundle);
    expect(r.ok).toBe(false);
  });

  test("text without numbers passes", () => {
    expect(checkWriting([{ text: "Ask whether your sleep affects your heart.", refs: ["metric:sleep_hours"] }], bundle).ok).toBe(true);
  });
});

test("bundleIds and allowedNumbers collect from nested values", () => {
  expect(bundleIds(bundle).has("flag:sleep_hours")).toBe(true);
  const allowed = allowedNumbers(bundle);
  expect(allowed.has("58")).toBe(true);
  expect(allowed.has("2026")).toBe(true);
  expect(allowed.has("61")).toBe(false);
});
