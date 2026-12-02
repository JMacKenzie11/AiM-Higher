import "server-only";

import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BOT_COLUMNS, botHealth, botStatusLabel, type BotRow, type BotRun, type BotStatus } from "./bots";

// THE BOT ALERTS (0308). Jason, 2026-10-29: when a bot goes Late,
// Stopped or Needs attention, or comes back to Running well, AiMS HQ
// tells his own Bot Management Grok Bot by webhook. Run by the bot
// health cron every 15 minutes across every instance, and straight
// after a bot reports a run through the MCP server.
//
// THE SERVICE ROLE, and only here. A cron has no person to act as, so
// this reads the bots with the admin client it is handed and writes
// one thing: diagnostic_bots.alert_status and alert_status_at, the
// status the webhook was last told. Nothing else in the module writes
// as the service role.
//
// THE WEBHOOK. POST to BOT_ALERT_WEBHOOK_URL, JSON. With
// BOT_ALERT_WEBHOOK_KEY set, it carries "Authorization: Bearer <key>",
// which is how a Grok Bot webhook receiver authenticates a sender
// (Jason, 2026-10-29). With BOT_ALERT_WEBHOOK_SECRET set, it is also
// signed: X-AiMS-Timestamp is the Unix time in seconds, and
// X-AiMS-Signature is "sha256=" + the hex HMAC-SHA256 of
// "<timestamp>.<body>", for a receiver that checks signatures. Both
// optional. A send that fails leaves alert_status as it was, so the
// next check tries again. With no URL set, statuses are recorded and
// nothing is sent.

const PROBLEMS: BotStatus[] = ["late", "stopped", "needs_attention"];

export type BotAlert = {
  event: "bot.status_changed";
  // automation: the bot's task names joined, kept for receivers built
  // before tasks (0334); tasks: the same, as a list.
  bot: { name: string; code: string; automation: string; tasks: string[]; client: string };
  status: BotStatus;
  status_label: string;
  previous_status: BotStatus | null;
  reason: string | null;
  last_run_at: string | null;
  at: string;
};

// Whether a change is worth a message: into a problem, between
// problems, or back to running well from one. Going live or pausing is
// recorded quietly.
export function alertWorthy(previous: BotStatus | null, next: BotStatus): boolean {
  if (previous === next) return false;
  if (PROBLEMS.includes(next)) return true;
  return next === "running_well" && previous !== null && PROBLEMS.includes(previous);
}

export function signAlert(body: string, secret: string, timestamp: number): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

// The headers an alert goes with: JSON, the bearer key, the signature,
// each when its setting is there.
export function alertHeaders(body: string, env: { key?: string; secret?: string }, timestamp: number): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (env.key) headers.authorization = `Bearer ${env.key}`;
  if (env.secret) {
    headers["x-aims-timestamp"] = String(timestamp);
    headers["x-aims-signature"] = signAlert(body, env.secret, timestamp);
  }
  return headers;
}

async function sendAlert(alert: BotAlert): Promise<"sent" | "not_configured" | "failed"> {
  const url = process.env.BOT_ALERT_WEBHOOK_URL;
  if (!url) return "not_configured";
  const body = JSON.stringify(alert);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: alertHeaders(
        body,
        { key: process.env.BOT_ALERT_WEBHOOK_KEY, secret: process.env.BOT_ALERT_WEBHOOK_SECRET },
        Math.floor(Date.now() / 1000)
      ),
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

type Loaded = BotRow & {
  diagnostic_bot_tasks: Array<{ diagnostic_client_tasks: { name: string; status: string; deployed_on: string | null; position: number } | null }> | null;
  diagnostic_clients: { name: string; archived_at: string | null } | null;
};

export type BotCheckSummary = { checked: number; changed: number; sent: number; failed: number; notConfigured: boolean };

// Checks every bot (or one), records each status change, and sends a
// webhook for the ones worth one.
export async function checkBots(admin: SupabaseClient, opts: { botId?: string; now?: Date } = {}): Promise<BotCheckSummary> {
  const now = opts.now ?? new Date();
  let q = admin
    .from("diagnostic_bots")
    .select(`${BOT_COLUMNS}, diagnostic_bot_tasks(diagnostic_client_tasks(name, status, deployed_on, position)), diagnostic_clients(name, archived_at)`)
    .limit(2000);
  if (opts.botId) q = q.eq("id", opts.botId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const bots = ((data ?? []) as unknown as Loaded[]).filter((b) => b.diagnostic_clients && !b.diagnostic_clients.archived_at);
  const summary: BotCheckSummary = { checked: bots.length, changed: 0, sent: 0, failed: 0, notConfigured: false };

  for (const bot of bots) {
    const { data: runRows } = await admin
      .from("diagnostic_bot_runs")
      .select("ran_at, result, items, note")
      .eq("bot_id", bot.id)
      .order("ran_at", { ascending: false })
      .limit(20);
    const runs = (runRows ?? []) as BotRun[];
    const tasks = (bot.diagnostic_bot_tasks ?? []).flatMap((l) => (l.diagnostic_client_tasks ? [l.diagnostic_client_tasks] : [])).sort((a, b) => a.position - b.position);
    const health = botHealth(bot, tasks.filter((t) => t.status === "deployed").map((t) => t.deployed_on), runs, now);
    if (health.status === bot.alert_status) continue;
    summary.changed++;

    if (alertWorthy(bot.alert_status, health.status)) {
      const outcome = await sendAlert({
        event: "bot.status_changed",
        bot: { name: bot.name, code: bot.code, automation: tasks.map((t) => t.name).join(", "), tasks: tasks.map((t) => t.name), client: bot.diagnostic_clients!.name },
        status: health.status,
        status_label: botStatusLabel(health.status),
        previous_status: bot.alert_status,
        reason: health.reason,
        last_run_at: runs[0]?.ran_at ?? null,
        at: now.toISOString(),
      });
      if (outcome === "failed") {
        summary.failed++;
        continue;
      }
      if (outcome === "sent") summary.sent++;
      else summary.notConfigured = true;
    }
    await admin.from("diagnostic_bots").update({ alert_status: health.status, alert_status_at: now.toISOString() }).eq("id", bot.id);
  }
  return summary;
}
