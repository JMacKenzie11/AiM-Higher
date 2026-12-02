// A client's bots (0308, simplified in 0334): whether each is running,
// and what the tasks they do have saved. Pure, so the pages, the alert
// check, the client dashboard and the MCP list tools all say the same
// thing.
//
// THE RULES (Jason, 2026-11-30).
//   Not live     none of its tasks is deployed, so nothing is expected
//                of the bot yet.
//   Stopped      no run for two and a half of its intervals: it has
//                missed two runs in a row.
//   Needs        its last run failed. Stopped outranks it.
//   attention
//   Late         no run for an interval and a half.
//   Running well otherwise.
// The interval is the bot's one timing setting, "should run at least
// once every" day, week, month or quarter. A bot that runs whenever
// someone plugs in a laptop is a week; a quarterly data pull is a
// quarter. Until the first run, the clock starts when its first task
// was deployed (or when the bot was added, if later).
//
// SAVINGS. A deployed task saves its hours a week from the day it was
// deployed, for each day one of its bots was running: a run within two
// and a half intervals before that day, or the same grace from when the
// bot started being expected. A deployed task with no bot counts every
// day. Money is each day's hours times its bots' hourly rate, shared
// equally when several bots do the task (lib/diagnostics/savings.ts).

export type RunEvery = "day" | "week" | "month" | "quarter";
export type BotStatus = "running_well" | "late" | "stopped" | "needs_attention" | "not_live";

export const RUN_EVERY: Array<{ value: RunEvery; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
];

export type BotRow = {
  id: string;
  client_id: string;
  // The plain name the lists show (0336); code is the key runs report under.
  name: string;
  code: string;
  run_every: RunEvery;
  hourly_rate: number;
  currency: "CAD" | "USD";
  alert_status: BotStatus | null;
  alert_status_at: string | null;
  created_at: string;
};

export const BOT_COLUMNS = "id, client_id, name, code, run_every, hourly_rate, currency, alert_status, alert_status_at, created_at";

export type BotRun = { ran_at: string; result: "worked" | "failed"; items?: number; note?: string | null };

export const BOT_STATUSES: Array<{ value: BotStatus; label: string }> = [
  { value: "running_well", label: "Running well" },
  { value: "late", label: "Late" },
  { value: "stopped", label: "Stopped" },
  { value: "needs_attention", label: "Needs attention" },
  { value: "not_live", label: "Not live yet" },
];

export function botStatusLabel(s: BotStatus): string {
  return BOT_STATUSES.find((x) => x.value === s)?.label ?? s;
}

export function runEveryLabel(e: RunEvery): string {
  return `At least once a ${e}`;
}

const DAY = 86_400_000;
const INTERVAL_DAYS: Record<RunEvery, number> = { day: 1, week: 7, month: 31, quarter: 92 };

export function intervalMs(e: RunEvery): number {
  return (INTERVAL_DAYS[e] ?? 7) * DAY;
}

// The day (YYYY-MM-DD) a bot started being expected to run: the first
// of its tasks' deployed days, or when it was added if later. Null
// while none of its tasks is deployed.
export function expectedFrom(bot: Pick<BotRow, "created_at">, deployedOn: Array<string | null>): number | null {
  const days = deployedOn.filter((d): d is string => Boolean(d)).map((d) => Date.parse(`${d}T00:00:00Z`));
  if (days.length === 0) return null;
  return Math.max(Math.min(...days), Date.parse(bot.created_at));
}

export type BotHealth = { status: BotStatus; reason: string | null; failedInARow: number };

// runs: newest first. deployedOn: the deployed days of the bot's
// deployed tasks (null for a task not deployed).
export function botHealth(bot: Pick<BotRow, "run_every" | "created_at">, deployedOn: Array<string | null>, runs: BotRun[], now: Date): BotHealth {
  let failedInARow = 0;
  for (const r of runs) {
    if (r.result !== "failed") break;
    failedInARow++;
  }
  const from = expectedFrom(bot, deployedOn);
  if (from == null) return { status: "not_live", reason: null, failedInARow };
  const interval = intervalMs(bot.run_every);
  const since = runs[0] ? Date.parse(runs[0].ran_at) : from;
  const quiet = now.getTime() - since;
  if (quiet > 2.5 * interval) {
    return { status: "stopped", reason: runs[0] ? "Missed two runs in a row" : "No run reported since its task was deployed", failedInARow };
  }
  if (failedInARow > 0) return { status: "needs_attention", reason: failedReason(runs[0], failedInARow), failedInARow };
  if (quiet > 1.5 * interval) return { status: "late", reason: "Its next run is overdue", failedInARow };
  return { status: "running_well", reason: null, failedInARow };
}

function failedReason(last: BotRun, inARow: number): string {
  const head = inARow === 1 ? "Last run failed" : `Failed ${inARow} times in a row`;
  return last.note ? `${head}: ${last.note}` : head;
}

// Monday 00:00 UTC of the week holding `now`.
export function weekStartUtc(now: Date): number {
  const dow = (now.getUTCDay() + 6) % 7;
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow);
}

export function runsThisWeek(runs: BotRun[], now: Date): number {
  const week = weekStartUtc(now);
  return runs.filter((r) => Date.parse(r.ran_at) >= week).length;
}

// A bot code from a client and a task: "Northline Fabrication",
// "Supplier invoice matching" → "northline-supplier-invoice-matching".
export function suggestBotCode(clientName: string, title: string): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const first = slug(clientName).split("-")[0] ?? "";
  return [first, slug(title)].filter(Boolean).join("-").slice(0, 60).replace(/-+$/, "");
}

export const BOT_CODE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
