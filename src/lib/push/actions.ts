"use server";

import { requireProfile } from "@/lib/auth/current-user";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isPushServiceEndpoint } from "./endpoint";
import { sendPush, vapidConfig } from "./send";

// Turning reminders on and off for this device, and a test (0344).
//
// Saving and removing go through the person's own client: the row is
// theirs by the table's rules, and save_push_subscription() always
// writes it for auth.uid(). Only the test send uses the service role,
// as every send does (send.ts), and only ever to the caller.

export type ReminderSubscription = { endpoint: string; p256dh: string; auth: string; deviceLabel: string | null };

type Result = { ok: true } | { ok: false; message: string };

export async function saveReminderSubscriptionAction(sub: ReminderSubscription): Promise<Result> {
  await requireProfile();
  if (!isPushServiceEndpoint(sub.endpoint) || !sub.p256dh || !sub.auth) {
    return { ok: false, message: "This browser didn't give a usable subscription. Try again." };
  }
  const db = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { error } = await db.rpc("save_push_subscription", {
    p_endpoint: sub.endpoint,
    p_p256dh: sub.p256dh,
    p_auth: sub.auth,
    p_device_label: sub.deviceLabel,
  });
  if (error) {
    console.error("save_push_subscription failed", error.message);
    return { ok: false, message: "Couldn't turn reminders on. Try again." };
  }
  return { ok: true };
}

// Removes this device for the caller. Another person's row is out of
// reach by the table's rules, so this can only ever remove their own.
export async function removeReminderSubscriptionAction(endpoint: string): Promise<Result> {
  await requireProfile();
  if (!isPushServiceEndpoint(endpoint)) return { ok: true };
  const db = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { error } = await db.from("push_subscriptions").delete().eq("endpoint", endpoint);
  if (error) return { ok: false, message: "Couldn't turn reminders off. Try again." };
  return { ok: true };
}

// Whether this device is on for the caller (a browser can hold a
// subscription its server no longer has: removed after a failure, or
// turned on there by someone else).
export async function reminderStateAction(endpoint: string): Promise<{ on: boolean }> {
  await requireProfile();
  if (!isPushServiceEndpoint(endpoint)) return { on: false };
  const db = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await db.from("push_subscriptions").select("id").eq("endpoint", endpoint).maybeSingle();
  return { on: Boolean(data) };
}

const TEST_EVERY_SECONDS = 20;

export async function sendTestReminderAction(): Promise<Result> {
  const session = await requireProfile();
  const vapid = vapidConfig();
  if (!vapid) return { ok: false, message: "Reminders aren't set up on this server yet." };
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const since = new Date(Date.now() - TEST_EVERY_SECONDS * 1000).toISOString();
  const { count } = await admin
    .from("push_log")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", session.profile.id)
    .eq("kind", "test")
    .gte("created_at", since);
  if ((count ?? 0) > 0) return { ok: false, message: "A test is on its way. Give it a few seconds." };
  const r = await sendPush(
    admin,
    session.profile.id,
    "test",
    {
      title: "Test reminder",
      body: "Reminders are on for this device. You'll get one at 8:00 on weekdays when a commitment is due.",
      // Back to Profile, where the test was sent: it proves a tap opens
      // the app, and needs no company (a Coach or admin in the
      // installed app may have none chosen yet).
      url: "/profile",
    },
    { vapid }
  );
  if (r.sent > 0) return { ok: true };
  return { ok: false, message: "The test didn't reach any of your devices. Turn reminders off and on again." };
}

// The public half of the key, for a browser subscribing from anywhere
// in the app (the nudge after a first commitment). Public by design.
export async function reminderPublicKeyAction(): Promise<string | null> {
  await requireProfile();
  return vapidConfig()?.publicKey ?? null;
}
