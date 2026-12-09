import "server-only";

import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendNotification, type PushSubscription, type SendResult } from "web-push";

import { isPushServiceEndpoint } from "./endpoint";

// SENDING A PUSH (Jason, 2026-12-08): one message to every device a
// person turned reminders on for (push_subscriptions, 0344).
//
// Through the service role, like insertNotification(): the caller is
// a scheduled job or the person's own test, and the subscriptions'
// bookkeeping (last_success_at, failure_count) has no write rule.
//
// Per device:
//   * not a browser push service (endpoint.ts): no request is made at
//     all; the row is deleted and counted as gone;
//   * accepted: last_success_at now, failure_count back to 0;
//   * 404 or 410: the device is no longer subscribed (the app was
//     removed, the permission withdrawn); its row is deleted;
//   * a timeout or a 5xx: tried once more, then counted as a failure.
// Each send is logged by outcome only, never its text: a Sentry
// breadcrumb and a push_log row.
//
// Built for more kinds of message later; today there are two: the
// daily reminder and the person's own test.

export type PushKind = "daily_reminder" | "test";

export type PushMessage = {
  title: string;
  body: string;
  // Where tapping it goes, a path in the app.
  url: string;
  // The number for the app icon's badge, where the device shows one.
  badge?: number;
};

export type PushOutcome = { sent: number; gone: number; failed: number };

type SubscriptionRow = { id: string; endpoint: string; p256dh: string; auth: string; failure_count: number };

export type VapidConfig = { publicKey: string; privateKey: string; subject: string };

export function vapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

// The tag every reminder shares, so today's replaces yesterday's if it
// is still on the screen.
export const REMINDER_TAG = "aims-reminder";

const TIMEOUT_MS = 10_000;

export type Sender = (sub: PushSubscription, payload: string, vapid: VapidConfig) => Promise<SendResult>;

const webPushSender: Sender = (sub, payload, vapid) =>
  sendNotification(sub, payload, {
    vapidDetails: vapid,
    TTL: 12 * 60 * 60,
    urgency: "normal",
    timeout: TIMEOUT_MS,
  });

function statusOf(err: unknown): number | null {
  const code = (err as { statusCode?: unknown })?.statusCode;
  return typeof code === "number" ? code : null;
}

function retriable(status: number | null): boolean {
  return status === null || status >= 500;
}

export async function sendPush(
  admin: SupabaseClient,
  profileId: string,
  kind: PushKind,
  message: PushMessage,
  opts: { vapid?: VapidConfig | null; send?: Sender } = {}
): Promise<PushOutcome> {
  const outcome: PushOutcome = { sent: 0, gone: 0, failed: 0 };
  const vapid = opts.vapid === undefined ? vapidConfig() : opts.vapid;
  if (!vapid) throw new Error("push is not configured: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are needed");
  const send = opts.send ?? webPushSender;

  const { data, error } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth, failure_count")
    .eq("profile_id", profileId);
  if (error) throw new Error(`reading push_subscriptions: ${error.message}`);
  const subs = (data ?? []) as SubscriptionRow[];

  const payload = JSON.stringify({ ...message, tag: REMINDER_TAG, kind });

  for (const sub of subs) {
    const target: PushSubscription = { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } };
    let status: number | null = null;
    let result: "sent" | "gone" | "failed" = "failed";
    const allowed = isPushServiceEndpoint(sub.endpoint);
    if (!allowed) result = "gone";
    for (let attempt = 1; allowed && attempt <= 2; attempt++) {
      try {
        const res = await send(target, payload, vapid);
        status = res.statusCode;
        result = "sent";
        break;
      } catch (err) {
        status = statusOf(err);
        if (status === 404 || status === 410) {
          result = "gone";
          break;
        }
        if (!retriable(status)) break;
      }
    }

    if (result === "sent") {
      outcome.sent++;
      await admin.from("push_subscriptions").update({ last_success_at: new Date().toISOString(), failure_count: 0 }).eq("id", sub.id);
    } else if (result === "gone") {
      outcome.gone++;
      await admin.from("push_subscriptions").delete().eq("id", sub.id);
    } else {
      outcome.failed++;
      await admin.from("push_subscriptions").update({ failure_count: sub.failure_count + 1 }).eq("id", sub.id);
    }

    Sentry.addBreadcrumb({ category: "push", level: result === "failed" ? "warning" : "info", data: { kind, outcome: result, status } });
    const { error: logError } = await admin
      .from("push_log")
      .insert({ profile_id: profileId, kind, outcome: result, status_code: status });
    if (logError) console.error("push_log insert failed", logError.message);
  }

  return outcome;
}
