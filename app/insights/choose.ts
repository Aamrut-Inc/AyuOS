import type { InsightsData } from "./data";
import { DAY_MS, dayMs } from "./stats";

// Which charts to show, in what order, decided from what data the person
// has. Plain rules for now; an AI ranking can later reorder this list and
// rewrite the reasons, but it picks only from CHART_IDS, never new charts.

export const CHART_IDS = [
  "glucose_day",
  "glucose_episodes",
  "glucose_profile",
  "glucose_weeks",
  "lab_trends",
  "sleep_trend",
  "heart_trend",
  "streak_calendar",
  "device_compare"
] as const;

export type ChartId = (typeof CHART_IDS)[number];

export interface ChartPick {
  id: ChartId;
  priority: number;
  reason: string;
}

export interface LockedChart {
  id: ChartId;
  title: string;
  unlock: string;
}

export const CHART_TITLES: Record<ChartId, string> = {
  glucose_day: "Your glucose, last 24 hours",
  glucose_episodes: "When you went out of range",
  glucose_profile: "Your typical day of glucose",
  glucose_weeks: "Time low and high, week by week",
  lab_trends: "Your lab results over time",
  sleep_trend: "How much you sleep",
  heart_trend: "Resting heart rate and HRV, against your usual",
  streak_calendar: "Your streaks",
  device_compare: "Oura and Whoop, side by side"
};

const PROVIDER_NAMES: Record<string, string> = {
  oura: "Oura",
  whoop: "Whoop",
  dexcom: "Dexcom",
  libre: "FreeStyle Libre",
  apple_health: "Apple Health"
};

export function providerName(id: string): string {
  return PROVIDER_NAMES[id] ?? id;
}

// Days with data in the `days` before (and including) the latest day.
function recentCount(days: string[], windowDays: number): number {
  if (days.length === 0) return 0;
  const last = Math.max(...days.map(dayMs));
  return days.filter((d) => dayMs(d) > last - windowDays * DAY_MS).length;
}

// Fresh data first: a source that stopped a month ago drops in the list.
function staleness(lastDay: string | undefined, today: string): number {
  if (!lastDay) return 0;
  const age = (dayMs(today) - dayMs(lastDay)) / DAY_MS;
  return age <= 3 ? 0 : age <= 30 ? 5 : 15;
}

// The provider with the most days in the 90 days before the newest data
// from any of them, so a tracker that stopped syncing gives way to the one
// still in use.
export function primaryProvider<T extends { day: string }>(byProvider: Record<string, T[]>): string | null {
  const lastDays = Object.values(byProvider).flatMap((rows) => (rows.length ? [dayMs(rows.at(-1)!.day)] : []));
  if (lastDays.length === 0) return null;
  const cutoff = Math.max(...lastDays) - 90 * DAY_MS;
  let best: string | null = null;
  let bestCount = 0;
  for (const [provider, rows] of Object.entries(byProvider)) {
    const count = rows.filter((r) => dayMs(r.day) > cutoff).length;
    if (count > bestCount) {
      best = provider;
      bestCount = count;
    }
  }
  return best;
}

export function overlapDays(a: { day: string }[], b: { day: string }[]): number {
  const set = new Set(a.map((r) => r.day));
  return b.filter((r) => set.has(r.day)).length;
}

export function chooseCharts(data: InsightsData): { shown: ChartPick[]; locked: LockedChart[] } {
  const shown: ChartPick[] = [];
  const locked: LockedChart[] = [];
  const lock = (id: ChartId, unlock: string) => locked.push({ id, title: CHART_TITLES[id], unlock });

  // Glucose
  const g = data.glucose;
  if (g) {
    const name = providerName(g.provider);
    const lastDay = new Date(g.lastT).toISOString().slice(0, 10);
    const stale = staleness(lastDay, data.today);
    const glucoseDays = new Set(g.readings.map((r) => new Date(r.t).toISOString().slice(0, 10))).size;
    if (g.readings.length >= 12) {
      shown.push({ id: "glucose_day", priority: 100 - stale * 3, reason: `${name}, with insulin and carbs you logged.` });
    }
    if (glucoseDays >= 3) {
      shown.push({ id: "glucose_episodes", priority: 98 - stale * 3, reason: `Lows and highs over the last ${Math.min(glucoseDays, 14)} days, by time of day.` });
    } else {
      lock("glucose_episodes", `Wear your CGM for at least 3 days (you have ${glucoseDays}).`);
    }
    if (glucoseDays >= 5) {
      shown.push({ id: "glucose_profile", priority: 95 - stale * 3, reason: `${glucoseDays} days stacked into one.` });
    } else {
      lock("glucose_profile", `Wear your CGM for at least 5 days (you have ${glucoseDays}).`);
    }
    const fullWeeks = g.weeks.filter((w) => w.days >= 4).length;
    if (fullWeeks >= 3) {
      shown.push({ id: "glucose_weeks", priority: 72 - stale, reason: "Lower is better for both lines." });
    } else {
      lock("glucose_weeks", "Needs 3 weeks of CGM data.");
    }
  } else {
    lock("glucose_day", "Connect Dexcom or FreeStyle Libre, or import glucose from Apple Health.");
    lock("glucose_episodes", "Connect a CGM (Dexcom or FreeStyle Libre).");
    lock("glucose_profile", "Connect a CGM (Dexcom or FreeStyle Libre).");
  }

  // Labs
  if (data.labs.length) {
    const tests = data.labs.length;
    shown.push({
      id: "lab_trends",
      priority: 90,
      reason: `${tests} repeated test${tests === 1 ? "" : "s"}, all sources.`
    });
  } else {
    lock("lab_trends", "Connect a hospital or upload lab report PDFs. A test needs at least two results to show a trend.");
  }

  // Sleep and heart
  const sleepProvider = primaryProvider(data.sleep);
  const sleepNights = sleepProvider ? recentCount(data.sleep[sleepProvider].map((n) => n.day), 90) : 0;
  if (sleepProvider && sleepNights >= 14) {
    shown.push({
      id: "sleep_trend",
      priority: 80 - staleness(data.sleep[sleepProvider].at(-1)?.day, data.today),
      reason: `${providerName(sleepProvider)}, last 90 days.`
    });
  } else {
    lock("sleep_trend", "Connect Oura or Whoop and wear it to bed for two weeks.");
  }

  const heartProvider = primaryProvider(data.heart);
  const heartDays = heartProvider ? recentCount(data.heart[heartProvider].map((n) => n.day), 90) : 0;
  if (heartProvider && heartDays >= 21) {
    shown.push({
      id: "heart_trend",
      priority: 76 - staleness(data.heart[heartProvider].at(-1)?.day, data.today),
      reason: `${providerName(heartProvider)}. Each day compared with your own usual, not with other people.`
    });
  } else {
    lock("heart_trend", heartProvider ? `Needs 3 weeks of readings to learn your usual (you have ${heartDays} days).` : "Connect Oura or Whoop.");
  }

  // Streaks: steps, else sleep, else glucose days.
  const streakSource =
    data.steps.length >= 30 ? "steps" : sleepProvider && data.sleep[sleepProvider].length >= 30 ? "sleep" : g && g.days.length >= 30 ? "glucose" : null;
  if (streakSource) {
    const what = { steps: "step counts", sleep: "nights of sleep", glucose: "days of glucose" }[streakSource];
    shown.push({ id: "streak_calendar", priority: 62, reason: `Your ${what}, last 6 months.` });
  } else {
    lock("streak_calendar", "Needs 30 days of steps, sleep or glucose.");
  }

  // Two wearables on the same nights.
  const sleepProviders = Object.keys(data.sleep).filter((p) => data.sleep[p].length > 0);
  if (sleepProviders.length >= 2 && overlapDays(data.sleep[sleepProviders[0]], data.sleep[sleepProviders[1]]) >= 14) {
    shown.push({ id: "device_compare", priority: 50, reason: "Same nights, both trackers." });
  } else if (sleepProviders.length === 1) {
    lock("device_compare", `Wear a second tracker alongside ${providerName(sleepProviders[0])} for two weeks.`);
  }

  shown.sort((a, b) => b.priority - a.priority);
  return { shown, locked };
}
