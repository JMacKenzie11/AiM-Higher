import { botHealth, type BotRow, type BotRun } from "./bots";
import { computeSavings, type Savings, type SavingsTask } from "./savings";

// THE CLIENT DASHBOARD'S FIGURES (0334; Jason, 2026-11-30, the approved
// mockup). From what portal_dashboard() returns: the client's tasks and
// the bots that do them. Hours and money saved come from savings.ts,
// the health rules from bots.ts, so the client sees what the admin
// pages see. Never a bot's code or a failure's reason: the function
// returns neither.

export type PortalTaskData = SavingsTask & { category: string | null };

export type PortalBotData = Pick<BotRow, "id" | "run_every" | "hourly_rate" | "currency" | "created_at"> & {
  runs: Array<Pick<BotRun, "ran_at" | "result">>;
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
};

const ORDER = { building: 0, requirements: 1, deployed: 2 } as const;

export function portalModel(tasks: PortalTaskData[], bots: PortalBotData[], now: Date): PortalModel {
  const norm = bots.map((b) => ({ ...b, hourly_rate: Number(b.hourly_rate) || 0, runs: b.runs.map((r) => ({ ...r })) as BotRun[] }));
  const savings = computeSavings(tasks, norm, now);
  const byTask = new Map(savings.tasks.map((t) => [t.id, t]));
  const health = new Map(
    norm.map((b) => [
      b.id,
      botHealth(
        b,
        tasks.filter((t) => t.status === "deployed" && t.bot_ids.includes(b.id)).map((t) => t.deployed_on),
        [...b.runs].sort((x, y) => y.ran_at.localeCompare(x.ran_at)),
        now
      ).status,
    ])
  );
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
  return { savings, live, coming, banner };
}
