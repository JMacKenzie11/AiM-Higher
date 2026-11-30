import { expectedFrom, intervalMs, weekStartUtc, type BotRow, type BotRun } from "./bots";

// What a client's automation tasks have saved (0334). Pure, so the
// client dashboard, its preview and the admin pages agree.
//
// THE RULE (Jason, 2026-11-30). A deployed task saves its hours a week
// from the day it was deployed. A day counts when one of its bots was
// running that day: a run in the two and a half intervals before the
// day's end, or the day falls inside the bot's grace (before it was
// expected, or within two and a half intervals of then). A deployed
// task with no bot counts every day. Timing does not change the total:
// a bot that runs whenever a laptop is plugged in and a quarterly pull
// both count the task's agreed hours.
//
// Money: each counted day's hours times the hourly rate of the task's
// bots, shared equally when there are several (a task done by a $50 bot
// and a $70 bot earns $60 an hour). A task with no bot has no rate and
// earns hours only.

export type SavingsTask = {
  id: string;
  name: string;
  hours_saved: number;
  status: "requirements" | "building" | "deployed";
  deployed_on: string | null;
  bot_ids: string[];
};

export type SavingsBot = Pick<BotRow, "id" | "run_every" | "hourly_rate" | "currency" | "created_at"> & { runs: BotRun[] };

export type TaskSavings = { id: string; name: string; hoursPerWeek: number; deployedOn: string; hours: number; money: number; countingNow: boolean };

export type Savings = {
  hours: number;
  money: number;
  currency: "CAD" | "USD" | null;
  hoursThisMonth: number;
  hoursPerWeekNow: number;
  hoursPerWeekComing: number;
  deployed: number;
  tasks: TaskSavings[];
  // Cumulative hours at the end of each week (Monday start), from the
  // first deployed week to this one.
  weeks: Array<{ start: number; hours: number }>;
};

const DAY = 86_400_000;

// A bot's runs as ascending times, and whether it was running at `t`.
function aliveAt(bot: SavingsBot, ranAsc: number[], from: number | null, t: number): boolean {
  const window = 2.5 * intervalMs(bot.run_every);
  if (from == null || t <= from + window) return true;
  // The last run at or before t.
  let lo = 0;
  let hi = ranAsc.length - 1;
  let last = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranAsc[mid] <= t) {
      last = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return last >= 0 && t - ranAsc[last] <= window;
}

export function computeSavings(tasks: SavingsTask[], bots: SavingsBot[], now: Date): Savings {
  const nowMs = now.getTime();
  const byId = new Map(bots.map((b) => [b.id, b]));
  const ranAsc = new Map(bots.map((b) => [b.id, b.runs.map((r) => Date.parse(r.ran_at)).filter(Number.isFinite).sort((a, z) => a - z)]));
  // When each bot started being expected: the first deployed day among
  // the tasks it does.
  const fromOf = new Map(
    bots.map((b) => [b.id, expectedFrom(b, tasks.filter((t) => t.status === "deployed" && t.bot_ids.includes(b.id)).map((t) => t.deployed_on))])
  );
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const weekly = new Map<number, number>();
  const out: TaskSavings[] = [];
  let hoursThisMonth = 0;
  let hoursPerWeekNow = 0;
  let hoursPerWeekComing = 0;

  for (const t of tasks) {
    const perWeek = Math.max(0, Number(t.hours_saved) || 0);
    if (t.status !== "deployed" || !t.deployed_on) {
      hoursPerWeekComing += perWeek;
      continue;
    }
    const taskBots = t.bot_ids.map((id) => byId.get(id)).filter((b): b is SavingsBot => Boolean(b));
    const rate = taskBots.length ? taskBots.reduce((a, b) => a + (Number(b.hourly_rate) || 0), 0) / taskBots.length : 0;
    const counts = (at: number) => taskBots.length === 0 || taskBots.some((b) => aliveAt(b, ranAsc.get(b.id) ?? [], fromOf.get(b.id) ?? null, at));
    const start = Date.parse(`${t.deployed_on}T00:00:00Z`);
    let hours = 0;
    for (let d = start; d < nowMs; d += DAY) {
      const end = Math.min(d + DAY, nowMs);
      if (!counts(end)) continue;
      const h = (perWeek / 7) * ((end - d) / DAY);
      hours += h;
      if (d >= monthStart) hoursThisMonth += h;
      const wk = weekStartUtc(new Date(d));
      weekly.set(wk, (weekly.get(wk) ?? 0) + h);
    }
    const countingNow = start <= nowMs && counts(nowMs);
    if (countingNow) hoursPerWeekNow += perWeek;
    out.push({ id: t.id, name: t.name, hoursPerWeek: perWeek, deployedOn: t.deployed_on, hours, money: hours * rate, countingNow });
  }

  const weeks: Savings["weeks"] = [];
  if (weekly.size) {
    let cum = 0;
    const last = weekStartUtc(now);
    for (let w = Math.min(...weekly.keys()); w <= last; w += 7 * DAY) {
      cum += weekly.get(w) ?? 0;
      weeks.push({ start: w, hours: cum });
    }
  }
  const rated = bots.find((b) => Number(b.hourly_rate) > 0);
  return {
    hours: out.reduce((a, t) => a + t.hours, 0),
    money: out.reduce((a, t) => a + t.money, 0),
    currency: rated?.currency ?? null,
    hoursThisMonth,
    hoursPerWeekNow,
    hoursPerWeekComing,
    deployed: out.length,
    tasks: out.sort((a, z) => z.hours - a.hours),
    weeks,
  };
}

