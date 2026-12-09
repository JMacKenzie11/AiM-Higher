import "server-only";

import { NextRequest } from "next/server";
import { forEachActiveInstance } from "@/lib/instances/for-each";
import { reminderLine, runDailyReminders } from "@/lib/push/daily-reminder";
import { vapidConfig } from "@/lib/push/send";

// Every 15 minutes: the daily commitment reminder (lib/push/daily-reminder.ts)
// on every active instance, for the companies where it is now 8 o'clock
// on a weekday. Once a person a day: a second run that hour sends
// nothing.
//
// Auth: standard CRON_SECRET bearer. Vercel cron entry in vercel.json.

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

async function handle(req: NextRequest): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return new Response("CRON_SECRET not configured", { status: 500 });
  }
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Without the keys nothing can be sent anywhere: say so once, red.
  const vapid = vapidConfig();
  if (!vapid) {
    console.log("[push-reminders] VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY or VAPID_SUBJECT is not set; nothing sent");
    return Response.json({ ok: false, error: "push not configured" }, { status: 500 });
  }

  const now = new Date();
  const summary = await forEachActiveInstance({
    job: "push-reminders",
    run: ({ admin }) => runDailyReminders(admin, { now, vapid }),
    line: reminderLine,
  });

  return Response.json(summary, { status: summary.ok ? 200 : 500 });
}
