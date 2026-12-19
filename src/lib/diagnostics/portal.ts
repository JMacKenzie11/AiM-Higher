import { botHealth, botStatusLabel, runEveryLabel, runsThisWeek, type BotRow, type BotRun, type BotStatus } from "./bots";
import { computeSavings, type Savings, type SavingsTask } from "./savings";

// THE CLIENT DASHBOARD'S FIGURES (0334; Jason, 2026-11-30, the approved
// mockup). From what portal_dashboard() returns: the client's tasks and
// the bots that do them. Hours and money saved come from savings.ts,
// the health rules from bots.ts, so the client sees what the admin
// pages see. Never a bot's code or a failure's reason: the function
// returns neither.

export type PortalTaskData = SavingsTask & { category: string | null };

// name and first_ran_on: since 0352. An instance without them reads
// none: the card says "Bot", and the first run is the earliest run
// returned.
export type PortalBotData = Pick<BotRow, "id" | "run_every" | "hourly_rate" | "currency" | "created_at"> & {
  name?: string | null;
  first_ran_on?: string | null;
  runs: Array<Pick<BotRun, "ran_at" | "result">>;
};

// THE BOT HEALTH CARD (Jason, 2026-12-19: "so they can see their bots
// and how they are running"). Each bot with the admin pages' status
// (bots.ts), in words for the client: never why a run failed, which
// only system admins see and portal_dashboard() does not return.
export type PortalBot = {
  id: string;
  name: string;
  status: BotStatus;
  label: string;
  // One plain line on what the status means for them. Null when all is
  // well.
  line: string | null;
  runEvery: string;
  tasks: string[];
  // The day it first ran (YYYY-MM-DD): the earlier of the day set on
  // the bot (0352) and its earliest recorded run.
  firstRanOn: string | null;
  lastRunAt: string | null;
  lastFailed: boolean;
  runsThisWeek: number;
};

export type PortalTask = {
  id: string;
  name: string;
  status: SavingsTask["status"];
  hoursPerWeek: number;
  hours: number;
  money: number;
  deployedOn: string | null;
  // Deployed, and one of its bots is running (or it has none).
  running: boolean;
};

export type PortalModel = {
  savings: Savings;
  // Deployed tasks, the most hours saved first.
  live: PortalTask[];
  // Building, then requirements; the most hours a week first.
  coming: PortalTask[];
  // A plain line when a deployed task's bots have all stopped or are
  // failing. Null when all is well.
  banner: { tone: "warn" | "bad"; lead: string; detail: string } | null;
  // The client's bots, the ones needing a look first.
  bots: PortalBot[];
};

const BOT_ORDER: Record<BotStatus, number> = { stopped: 0, needs_attention: 1, late: 2, running_well: 3, not_live: 4 };

const BOT_LINE: Record<BotStatus, string | null> = {
  stopped: "It hasn't run lately, so its hours aren't being counted. We've been alerted and are looking at it.",
  needs_attention: "Its last run didn't finish. We've been alerted.",
  late: "Its next run is overdue.",
  running_well: null,
  not_live: "It starts once its automation goes live.",
};

const ORDER = { building: 0, requirements: 1, deployed: 2 } as const;

export function portalModel(tasks: PortalTaskData[], bots: PortalBotData[], now: Date): PortalModel {
  const norm = bots.map((b) => ({ ...b, hourly_rate: Number(b.hourly_rate) || 0, runs: b.runs.map((r) => ({ ...r })) as BotRun[] }));
  const savings = computeSavings(tasks, norm, now);
  const byTask = new Map(savings.tasks.map((t) => [t.id, t]));
  const newestFirst = new Map(norm.map((b) => [b.id, [...b.runs].sort((x, y) => y.ran_at.localeCompare(x.ran_at))]));
  const health = new Map(
    norm.map((b) => [
      b.id,
      botHealth(
        b,
        tasks.filter((t) => t.status === "deployed" && t.bot_ids.includes(b.id)).map((t) => t.deployed_on),
        newestFirst.get(b.id) ?? [],
        now
      ).status,
    ])
  );
  const botList: PortalBot[] = norm
    .map((b) => {
      const runs = newestFirst.get(b.id) ?? [];
      const status = health.get(b.id) ?? "not_live";
      return {
        id: b.id,
        name: b.name?.trim() || "Bot",
        status,
        label: botStatusLabel(status),
        line: BOT_LINE[status],
        runEvery: runEveryLabel(b.run_every),
        tasks: tasks.filter((t) => t.bot_ids.includes(b.id)).map((t) => t.name),
        firstRanOn: [b.first_ran_on ?? null, runs.length ? runs[runs.length - 1].ran_at.slice(0, 10) : null].filter((d): d is string => Boolean(d)).sort()[0] ?? null,
        lastRunAt: runs[0]?.ran_at ?? null,
        lastFailed: runs[0]?.result === "failed",
        runsThisWeek: runsThisWeek(runs, now),
      };
    })
    .sort((a, z) => BOT_ORDER[a.status] - BOT_ORDER[z.status] || a.name.localeCompare(z.name));
  const all: PortalTask[] = tasks.map((t) => {
    const s = byTask.get(t.id);
    return {
      id: t.id,
      name: t.name,
      status: t.status,
      hoursPerWeek: Number(t.hours_saved) || 0,
      hours: s?.hours ?? 0,
      money: s?.money ?? 0,
      deployedOn: t.deployed_on,
      running: Boolean(s?.countingNow),
    };
  });
  const live = all.filter((t) => t.status === "deployed").sort((a, b) => b.hours - a.hours);
  const coming = all.filter((t) => t.status !== "deployed").sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.hoursPerWeek - a.hoursPerWeek);

  // A deployed task is in trouble when every bot it has is stopped, or
  // one is failing.
  const stopped = tasks.filter((t) => t.status === "deployed" && t.bot_ids.length && t.bot_ids.every((id) => health.get(id) === "stopped"));
  const failing = tasks.filter((t) => t.status === "deployed" && t.bot_ids.some((id) => health.get(id) === "needs_attention"));
  let banner: PortalModel["banner"] = null;
  if (stopped.length) {
    banner = {
      tone: "bad",
      lead: stopped.length === 1 ? `${stopped[0].name} has stopped running.` : `${stopped.length} automations have stopped running.`,
      detail: "We've been alerted and are looking at it. Its hours aren't counted until it runs again.",
    };
  } else if (failing.length) {
    banner = {
      tone: "warn",
      lead: failing.length === 1 ? `${failing[0].name} needs a look.` : `${failing.length} automations need a look.`,
      detail: "Its last run didn't finish. We've been alerted.",
    };
  }
  return { savings, live, coming, banner, bots: botList };
}
