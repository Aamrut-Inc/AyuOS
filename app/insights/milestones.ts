import type { InsightsData } from "./data";
import { primaryProvider, providerName } from "./choose";
import { DAY_MS, dayMs, mean, streaks } from "./stats";
import { shortDate } from "./svg";

// Small wins worth celebrating, computed from the person's own data. Only
// good news or neutral facts: nothing here scolds, and nothing rewards an
// unhealthy target (e.g. ever-lower glucose).

export interface Milestone {
  icon: string;
  title: string;
  detail: string;
}

const SLEEP_GOAL_H = 7;
const STEP_GOAL = 8000;

const fmtInt = (v: number) => Math.round(v).toLocaleString("en-US");

export function computeMilestones(data: InsightsData): Milestone[] {
  const out: Milestone[] = [];

  // Glucose: this week's time in range.
  const g = data.glucose;
  if (g) {
    const lastDay = dayMs(new Date(g.lastT).toISOString().slice(0, 10));
    const sum = (from: number, to: number) => {
      const days = g.days.filter((d) => dayMs(d.day) > lastDay - to * DAY_MS && dayMs(d.day) <= lastDay - from * DAY_MS);
      const n = days.reduce((a, d) => a + d.n, 0);
      return { pct: n ? (100 * days.reduce((a, d) => a + d.inRange, 0)) / n : null, days: days.length };
    };
    const thisWeek = sum(0, 7);
    const lastWeek = sum(7, 14);
    if (thisWeek.pct !== null && thisWeek.days >= 5) {
      if (lastWeek.pct !== null && lastWeek.days >= 5 && thisWeek.pct - lastWeek.pct >= 3) {
        out.push({ icon: "📈", title: `Time in range up to ${Math.round(thisWeek.pct)}%`, detail: `From ${Math.round(lastWeek.pct)}% the week before.` });
      } else if (thisWeek.pct >= 70) {
        out.push({ icon: "🎯", title: `${Math.round(thisWeek.pct)}% time in range this week`, detail: "Above the 70% that diabetes guidelines aim for." });
      }
    }
    const best = g.weeks.filter((w) => w.days >= 5).sort((a, b) => b.inRange / b.n - a.inRange / a.n)[0];
    if (best && best.inRange / best.n >= 0.7) {
      out.push({ icon: "🏆", title: `Best week: ${Math.round((100 * best.inRange) / best.n)}% in range`, detail: `Week of ${shortDate(best.week)}.` });
    }
    const dayStreak = streaks(
      g.days.filter((d) => d.n >= 50).map((d) => ({ day: d.day, met: d.inRange / d.n >= 0.7 })),
      data.today
    );
    if (dayStreak.current >= 3) {
      out.push({ icon: "🔥", title: `${dayStreak.current} days in a row at 70%+ in range`, detail: "Your current run." });
    }
  }

  // Glucose wins can fill the row on their own; keep room for the rest.
  out.splice(2);

  // Sleep streaks.
  const sp = primaryProvider(data.sleep);
  if (sp) {
    const s = streaks(data.sleep[sp].map((n) => ({ day: n.day, met: n.hours >= SLEEP_GOAL_H })), data.today);
    if (s.current >= 3) {
      out.push({ icon: "🌙", title: `${s.current} nights in a row with 7+ hours`, detail: `Your current run (${providerName(sp)}).` });
    }
    if (s.longest >= 3 && s.longestEnd) {
      out.push({ icon: "😴", title: `Longest run of 7-hour nights: ${s.longest}`, detail: `Ended ${shortDate(s.longestEnd)}.` });
    }
  }

  // Steps.
  if (data.steps.length) {
    const best = data.steps.reduce((a, b) => (b.steps > a.steps ? b : a));
    out.push({ icon: "👟", title: `Most steps in a day: ${fmtInt(best.steps)}`, detail: shortDate(best.day) + "." });
    const s = streaks(data.steps.map((d) => ({ day: d.day, met: d.steps >= STEP_GOAL })), data.today);
    if (s.longest >= 5 && s.longestEnd) {
      out.push({ icon: "🔥", title: `${s.longest} days in a row with ${fmtInt(STEP_GOAL)}+ steps`, detail: `Your longest run, ended ${shortDate(s.longestEnd)}.` });
    }
  }

  // Resting heart rate and HRV: latest 30 days vs the first 30 days on record.
  const hp = primaryProvider(data.heart);
  if (hp) {
    const rows = data.heart[hp];
    const first = dayMs(rows[0].day);
    const last = dayMs(rows.at(-1)!.day);
    if (last - first >= 90 * DAY_MS) {
      const early = rows.filter((r) => dayMs(r.day) < first + 30 * DAY_MS);
      const late = rows.filter((r) => dayMs(r.day) > last - 30 * DAY_MS);
      const avg = (rs: typeof rows, k: "rhr" | "hrv") => mean(rs.map((r) => r[k]).filter((v): v is number => v !== null));
      const [r0, r1] = [avg(early, "rhr"), avg(late, "rhr")];
      const [h0, h1] = [avg(early, "hrv"), avg(late, "hrv")];
      const since = new Date(first).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" });
      if (r0 !== null && r1 !== null && r0 - r1 >= 2) {
        out.push({ icon: "❤️", title: `Resting heart rate down ${Math.round(r0 - r1)} bpm`, detail: `Your last 30 days vs. your first, ${since} (${providerName(hp)}).` });
      }
      if (h0 !== null && h1 !== null && h0 > 0 && (h1 - h0) / h0 >= 0.1) {
        out.push({ icon: "💚", title: `HRV up ${Math.round((100 * (h1 - h0)) / h0)}%`, detail: `Your last 30 days vs. your first, ${since} (${providerName(hp)}).` });
      }
    }
  }

  // Labs back in range.
  for (const lab of data.labs) {
    const [prev, latest] = lab.points.slice(-2);
    const inRange = (p: (typeof lab.points)[number]) =>
      (p.refLow === null || p.value >= p.refLow) && (p.refHigh === null || p.value <= p.refHigh) && (p.refLow !== null || p.refHigh !== null);
    const outOfRange = (p: (typeof lab.points)[number]) => (p.refLow !== null && p.value < p.refLow) || (p.refHigh !== null && p.value > p.refHigh);
    if (prev && latest && outOfRange(prev) && inRange(latest)) {
      out.push({ icon: "✅", title: `${lab.name} back in range`, detail: `${latest.value}${lab.unit ? " " + lab.unit : ""} on ${shortDate(latest.date)}.` });
    }
  }

  // Always something to show once there's data.
  const top = out.slice(0, 5);
  if (data.daysOnRecord > 0) {
    top.push({
      icon: "📚",
      title: `${fmtInt(data.daysOnRecord)} days of your health on record`,
      detail: `From ${data.sources.length} source${data.sources.length === 1 ? "" : "s"}, all kept on this Mac.`
    });
  }

  return top;
}
