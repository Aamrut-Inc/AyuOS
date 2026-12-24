import { describe, expect, test } from "bun:test";
import { computeFlags, fmtValue, type MetricSummary } from "./flags";

// Short names for the measure ids used in the range tables.
const IDS = {
  rhr: { id: "oura:sleep_lowest_heart_rate", unit: "bpm", decimals: 0 },
  hrv: { id: "oura:sleep_average_hrv", unit: "ms", decimals: 0 },
  spo2: { id: "oura:oxygen_saturation", unit: "%", decimals: 1 },
  sleep_hours: { id: "oura:sleep_total_duration", unit: "h", decimals: 1 },
  steps: { id: "oura:steps", unit: "steps", decimals: 0 }
} as const;

function summary(key: keyof typeof IDS, now: number | null, before: number | null, extra: Partial<MetricSummary> = {}): MetricSummary {
  const w = (mean: number | null) => ({ from: "2026-09-16", to: "2026-12-14", days: mean === null ? 0 : 80, mean, min: mean, max: mean });
  const m = IDS[key];
  return { id: m.id, name: key, unit: m.unit, decimals: m.decimals, hoursMinutes: key === "sleep_hours", current: w(now), previous: w(before), latest: null, ...extra };
}

describe("computeFlags", () => {
  test("no flags when everything is in range and steady", () => {
    expect(computeFlags([summary("rhr", 58, 57), summary("spo2", 96.5, 96.6), summary("hrv", 40, 41)])).toEqual([]);
  });

  test("out of range uses the code range table", () => {
    const [f] = computeFlags([summary("sleep_hours", 6.2, 6.3)]);
    expect(f.kinds).toEqual(["out_of_range"]);
    expect(f.text).toBe("Average 6 h 12 min over the last 90 days (range 7–9 h)");
  });

  test("a worse change past the threshold is flagged; a better one is not", () => {
    expect(computeFlags([summary("rhr", 63, 57)])[0].kinds).toEqual(["changed"]);
    expect(computeFlags([summary("rhr", 52, 58)])).toEqual([]);
    expect(computeFlags([summary("hrv", 30, 40)])[0].kinds).toEqual(["changed"]); // -25%
    expect(computeFlags([summary("hrv", 37, 40)])).toEqual([]); // -7.5%
  });

  test("HRV and steps are never flagged as out of range (no agreed range)", () => {
    expect(computeFlags([summary("hrv", 12, 12), summary("steps", 900, 900)])).toEqual([]);
  });

  test("several reasons for one metric give one line", () => {
    const flags = computeFlags([summary("sleep_hours", 6.2, 7.1)]);
    expect(flags).toHaveLength(1);
    expect(flags[0].kinds).toEqual(["out_of_range", "changed"]);
    expect(flags[0].text).toContain("down from 7 h 6 min");
  });

  test("SpO2: many low nights are flagged even with a normal average", () => {
    const [f] = computeFlags([summary("spo2", 95.4, 95.5, { lowNights: { count: 20, of: 72 } })]);
    expect(f.kinds).toEqual(["low_nights"]);
    expect(f.text).toBe("Below 92% on 20 of 72 nights (28%)");
  });

  test("urgent comes first", () => {
    const flags = computeFlags([summary("sleep_hours", 6, 6), summary("spo2", 88.5, 95)]);
    expect(flags[0].metric).toBe("oura:oxygen_saturation");
    expect(flags[0].kinds[0]).toBe("urgent");
  });

  test("too little data in a window: no change flag", () => {
    const s = summary("rhr", 70, 55);
    s.previous.days = 10;
    expect(computeFlags([s])).toEqual([]);
  });
});

test("fmtValue rounds per metric", () => {
  expect(fmtValue({ decimals: 1, hoursMinutes: true }, 6.999)).toBe("7 h 0 min");
  expect(fmtValue({ decimals: 0, hoursMinutes: false }, 5840.4)).toBe("5,840");
  expect(fmtValue({ decimals: 1, hoursMinutes: false }, 96.04)).toBe("96.0");
  expect(fmtValue({ decimals: 0, hoursMinutes: false }, 58.5)).toBe("59");
});
