import { expect, test } from "bun:test";
import { chooseCharts, primaryProvider } from "./choose";
import type { InsightsData } from "./data";
import { computeMilestones } from "./milestones";
import { renderInsights } from "./page";
import { DAY_MS, baselineDeviations, dailyProfile, dayMs, dayStr, glucoseEpisodes, gmi, rollingMean, streaks, timeInRanges } from "./stats";
import { niceTicks } from "./svg";

// Synthetic data only: no database, no real person.

const empty = (today = "2026-12-06"): InsightsData => ({
  today,
  glucose: null,
  labs: [],
  sleep: {},
  heart: {},
  steps: [],
  daysOnRecord: 0,
  sources: []
});

const daysBack = (end: string, count: number) => Array.from({ length: count }, (_, i) => dayStr(dayMs(end) - (count - 1 - i) * DAY_MS));

function withGlucose(data: InsightsData, days: number, value = (i: number) => 100 + (i % 12) * 10): InsightsData {
  const lastT = dayMs(data.today) + 12 * 3_600_000;
  const readings = Array.from({ length: days * 288 }, (_, i) => ({ t: lastT - (days * 288 - 1 - i) * 300_000, v: value(i) }));
  const byDay = new Map<string, { inRange: number; low: number; high: number; n: number }>();
  for (const r of readings) {
    const d = dayStr(r.t);
    const cur = byDay.get(d) ?? { inRange: 0, low: 0, high: 0, n: 0 };
    cur.n++;
    if (r.v >= 70 && r.v <= 180) cur.inRange++;
    else if (r.v < 70) cur.low++;
    else cur.high++;
    byDay.set(d, cur);
  }
  return {
    ...data,
    glucose: {
      provider: "dexcom",
      lastT,
      readings: readings.filter((r) => r.t > lastT - 14 * DAY_MS),
      events: [{ t: lastT - 3_600_000, kind: "insulin_dose", value: 4, unit: "units", context: "fastActing" }],
      weeks: [],
      days: [...byDay.entries()].map(([day, v]) => ({ day, ...v }))
    }
  };
}

test("stats: rolling mean needs half a window, time in range uses the consensus cut-offs", () => {
  const pts: [number, number][] = [0, 1, 2, 3].map((i) => [i * DAY_MS, i * 10]);
  expect(rollingMean(pts, 4)).toEqual([
    [DAY_MS, 5],
    [2 * DAY_MS, 10],
    [3 * DAY_MS, 15]
  ]);
  const tir = timeInRanges([50, 60, 70, 180, 181, 250, 251, 100]);
  expect(tir).toEqual({ veryLow: 0.125, low: 0.125, inRange: 0.375, high: 0.25, veryHigh: 0.125 });
  expect(gmi(154)).toBeCloseTo(6.99, 2);
  expect(niceTicks(0, 100)).toEqual([0, 25, 50, 75, 100]);
});

test("stats: streaks break on a missed day and on a day with no data", () => {
  const met = (day: string, ok = true) => ({ day, met: ok });
  const s = streaks([met("2026-12-01"), met("2026-12-02"), met("2026-12-03", false), met("2026-12-04"), met("2026-12-06")], "2026-12-06");
  expect(s).toEqual({ longest: 2, longestEnd: "2026-12-02", current: 1 });
  // A run that ended last week isn't "current".
  expect(streaks([met("2026-11-20"), met("2026-11-21")], "2026-12-06").current).toBe(0);
});

test("stats: the daily profile buckets by local time of day", () => {
  const readings = Array.from({ length: 10 }, (_, i) => ({ t: i * DAY_MS + 8 * 3_600_000 + 60_000, v: 100 + i }));
  const [row] = dailyProfile(readings);
  expect(row.hour).toBe(8.25);
  expect(row.p50).toBe(104.5);
});

test("a person with no data gets no charts, only what to connect", () => {
  const { shown, locked } = chooseCharts(empty());
  expect(shown).toEqual([]);
  expect(locked.map((l) => l.id)).toEqual(expect.arrayContaining(["glucose_day", "lab_trends", "sleep_trend", "heart_trend"]));
  expect(renderInsights(empty())).toContain("Charts appear once your data does");
});

test("a CGM wearer sees glucose first; three days is too few for the profile", () => {
  const three = chooseCharts(withGlucose(empty(), 3));
  expect(three.shown.map((s) => s.id)).toEqual(["glucose_day", "glucose_episodes"]);
  expect(three.locked.find((l) => l.id === "glucose_profile")?.unlock).toContain("at least 5 days");

  const twoWeeks = chooseCharts(withGlucose(empty(), 14));
  expect(twoWeeks.shown.map((s) => s.id).slice(0, 3)).toEqual(["glucose_day", "glucose_episodes", "glucose_profile"]);
});

test("labs need two dates; a test that came back into range is a milestone", () => {
  const data: InsightsData = {
    ...empty(),
    labs: [
      {
        key: "13457-7",
        name: "LDL cholesterol",
        unit: "mg/dL",
        points: [
          { date: "2025-03-01", value: 142, refLow: null, refHigh: 100, source: "epic" },
          { date: "2026-03-01", value: 96, refLow: null, refHigh: 100, source: "lab_pdf" }
        ]
      }
    ]
  };
  expect(chooseCharts(data).shown.map((s) => s.id)).toEqual(["lab_trends"]);
  expect(computeMilestones(data).map((m) => m.title)).toContain("LDL cholesterol back in range");
  const html = renderInsights(data);
  expect(html).toContain("LDL cholesterol over time");
  expect(html).toContain("normal under 100");
});

test("sleep follows the tracker still in use, and two trackers unlock the comparison", () => {
  const nights = (end: string, count: number, hours: number) => daysBack(end, count).map((day) => ({ day, hours, score: null }));
  // Oura stopped two months ago; Whoop is current.
  const data: InsightsData = {
    ...empty(),
    sleep: { oura: nights("2026-10-01", 200, 7.5), whoop: nights("2026-12-05", 120, 6.5) }
  };
  expect(primaryProvider(data.sleep)).toBe("whoop");
  const ids = chooseCharts(data).shown.map((s) => s.id);
  expect(ids).toContain("sleep_trend");
  expect(ids).toContain("device_compare");
  expect(ids).toContain("streak_calendar");
  const html = renderInsights(data);
  expect(html).toContain("Whoop, last 90 days");
  expect(html).toContain("more sleep counted by Oura");
  expect(html).not.toContain("couldn't be drawn");
});

test("milestones only celebrate: a bad week isn't mentioned", () => {
  const good = computeMilestones(withGlucose(empty(), 14, () => 120)).map((m) => m.title);
  expect(good).toContain("100% time in range this week");
  const bad = computeMilestones(withGlucose(empty(), 14, () => 220)).map((m) => m.title);
  expect(bad.some((t) => /range/.test(t))).toBe(false);
});

test("every chart renders on full synthetic data without an error", () => {
  const steps = daysBack("2026-12-05", 200).map((day, i) => ({ day, steps: 5000 + (i % 9) * 1000 }));
  const heart = { oura: daysBack("2026-12-05", 200).map((day, i) => ({ day, rhr: 60 - i / 50, hrv: 40 + i / 10 })) };
  const data: InsightsData = {
    ...withGlucose(empty(), 30),
    sleep: { oura: daysBack("2026-12-05", 200).map((day, i) => ({ day, hours: 6 + (i % 4) * 0.6, score: 80 })) },
    heart,
    steps,
    daysOnRecord: 200,
    sources: ["oura", "dexcom"]
  };
  data.glucose!.weeks = [
    { week: "2026-11-09", inRange: 800, low: 30, high: 170, n: 1000, days: 7 },
    { week: "2026-11-16", inRange: 700, low: 50, high: 250, n: 1000, days: 7 },
    { week: "2026-11-23", inRange: 900, low: 10, high: 90, n: 1000, days: 7 }
  ];
  const html = renderInsights(data);
  for (const id of ["glucose_day", "glucose_episodes", "glucose_profile", "glucose_weeks", "sleep_trend", "heart_trend", "streak_calendar"]) {
    expect(html).toContain(`id="${id}"`);
  }
  expect(html).not.toContain("couldn't be drawn");
  expect(html).not.toContain("NaN");
  expect(computeMilestones(data).map((m) => m.title)).toContain("Resting heart rate down 3 bpm");
});

test("stats: a low counts after 15 minutes and ends after 15 minutes back in range", () => {
  const at = (min: number, v: number) => ({ t: min * 60_000, v });
  // 5-minute readings: 10 min low (too short), then a 20 min low with a
  // 5-minute blip back in range (one spell), then a long high.
  const values = [100, 65, 66, 100, 100, 100, 60, 52, 100, 64, 66, 100, 100, 100, 100, 200, 260, 210, 190, 185, 100];
  const eps = glucoseEpisodes(values.map((v, i) => at(i * 5, v)));
  expect(eps.map((e) => [e.kind, e.start / 60_000, e.minutes, e.extreme, e.severe])).toEqual([
    ["low", 30, 25, 52, true],
    ["high", 75, 25, 260, true]
  ]);
  // A sensor gap ends a spell instead of stretching it.
  expect(glucoseEpisodes([at(0, 60), at(5, 60), at(120, 60), at(125, 100)]).length).toBe(0);
});

test("stats: deviations compare each day with the four weeks before it", () => {
  const rows = daysBack("2026-12-05", 30).map((day, i) => ({ day, value: i < 29 ? 60 + (i % 2) : 70 }));
  const devs = baselineDeviations(rows);
  // The first 14 days have no baseline yet.
  expect(devs[0].day).toBe(rows[14].day);
  const last = devs.at(-1)!;
  expect(last.baseline).toBeCloseTo(60.5, 1);
  expect(last.diff).toBeCloseTo(9.5, 1);
  expect(Math.abs(last.diff)).toBeGreaterThan(last.sd);
});

test("the out-of-range chart lists each spell with its time", () => {
  // Readings start at 12:05pm, so index 167 is 2:00am: a low every night 2-3am.
  const data = withGlucose(empty(), 7, (i) => ((i % 288) >= 167 && (i % 288) < 179 ? 62 : 120));
  const html = renderInsights(data);
  expect(html).toContain('id="glucose_episodes"');
  expect(html).toContain("2:00am");
  expect(html).toContain("12am–3am"); // the block most lows start in
  expect(html).not.toContain("couldn't be drawn");
});
