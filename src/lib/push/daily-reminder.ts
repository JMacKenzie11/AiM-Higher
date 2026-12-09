import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, fridayOf } from "@/lib/dates";
import { commitmentsPageWindow, isOpenOnCommitmentsPage } from "@/lib/commitments/page-window";
import { buildReminder, type ReminderCommitment } from "./reminder-message";
import { sendPush, type PushOutcome, type Sender, type VapidConfig } from "./send";

// THE DAILY REMINDER (Jason, 2026-12-08). Runs every 15 minutes on one
// instance (the push-reminders cron fans it out). It finds the
// companies where it is now the 8 o'clock hour on a weekday, and for
// each person there with reminders on, works out what to say
// (reminder-message.ts) and sends it to their devices (send.ts).
//
// Once a person, a day: a row in push_reminder_runs is written before
// sending, and a second run that hour finds it and sends nothing. A
// run that falls anywhere in the hour sends, so a late cron still
// delivers.
//
// What it counts is what the Commitments page shows the person
// (lib/commitments/page-window.ts): their open commitments in every
// company they hold one in, each within its company's page window.
// It reads commitments, companies, quarters, profiles and
// push_subscriptions; nothing about anyone's conversations.

export const REMINDER_HOUR = 8;

export type DailyReminderSummary = {
  companies: number;
  people: number;
  sent: number;
  gone: number;
  failed: number;
  alreadySent: number;
  nothingToSay: number;
};

type CompanyRow = { id: string; timezone: string | null };
type OpenRow = {
  id: string;
  company_id: string;
  owner_id: string;
  description: string;
  due_date: string;
  week_ending: string;
  status: string;
};

// The local date, weekday (0 Sunday) and hour of an instant in a zone.
export function localClock(now: Date, timezone: string): { date: string; weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  return { date, weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), hour: Number(get("hour")) };
}

export function isReminderHour(now: Date, timezone: string): boolean {
  const { weekday, hour } = localClock(now, timezone);
  return weekday >= 1 && weekday <= 5 && hour === REMINDER_HOUR;
}

const tzOf = (c: CompanyRow) => c.timezone || "America/Anchorage";

// PostgREST answers at most 1000 rows and says nothing when it stops.
const PAGE = 1000;
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`reading ${what}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export async function runDailyReminders(
  admin: SupabaseClient,
  opts: { now?: Date; vapid?: VapidConfig | null; send?: Sender } = {}
): Promise<DailyReminderSummary> {
  const now = opts.now ?? new Date();
  const summary: DailyReminderSummary = { companies: 0, people: 0, sent: 0, gone: 0, failed: 0, alreadySent: 0, nothingToSay: 0 };

  const { data: companies, error: cErr } = await admin
    .from("companies")
    .select("id, timezone")
    .eq("status", "active")
    .is("deleted_at", null);
  if (cErr) throw new Error(`reading companies: ${cErr.message}`);
  const byId = new Map(((companies ?? []) as CompanyRow[]).map((c) => [c.id, c]));
  const due = [...byId.values()].filter((c) => isReminderHour(now, tzOf(c)));
  summary.companies = due.length;
  if (due.length === 0) return summary;

  // Who has reminders on, and is still an active person.
  const subs = await readAll<{ profile_id: string }>(
    (from, to) => admin.from("push_subscriptions").select("profile_id").order("id").range(from, to),
    "push_subscriptions"
  );
  const subscribed = [...new Set(subs.map((s) => s.profile_id))];
  if (subscribed.length === 0) return summary;
  const { data: active, error: pErr } = await admin.from("profiles").select("id").in("id", subscribed).eq("status", "active");
  if (pErr) throw new Error(`reading profiles: ${pErr.message}`);
  const people = ((active ?? []) as Array<{ id: string }>).map((p) => p.id);
  if (people.length === 0) return summary;

  // Every open commitment they own, in any company.
  const open = await readAll<OpenRow>(
    (from, to) =>
      admin
        .from("commitments")
        .select("id, company_id, owner_id, description, due_date, week_ending, status")
        .in("owner_id", people)
        .eq("status", "open")
        .is("deleted_at", null)
        .is("parked_at", null)
        .order("id")
        .range(from, to),
    "commitments"
  );

  // Each company's page window: its open quarter and its own Friday.
  const companyIds = [...new Set(open.map((r) => r.company_id))];
  const { data: quarters, error: qErr } = companyIds.length
    ? await admin.from("quarters").select("company_id, start_date").in("company_id", companyIds).eq("status", "open")
    : { data: [], error: null };
  if (qErr) throw new Error(`reading quarters: ${qErr.message}`);
  const quarterStart = new Map(((quarters ?? []) as Array<{ company_id: string; start_date: string }>).map((q) => [q.company_id, q.start_date]));
  const windowFor = (companyId: string) => {
    const company = byId.get(companyId);
    const today = localClock(now, company ? tzOf(company) : "America/Anchorage").date;
    return commitmentsPageWindow(quarterStart.get(companyId) ?? null, fridayOf(today));
  };
  const windows = new Map(companyIds.map((id) => [id, windowFor(id)]));

  // A person is reminded when a company they hold an open commitment
  // in has reached the hour; their day is that company's day.
  const dueIds = new Set(due.map((c) => c.id));
  for (const person of people) {
    const theirs = open.filter((r) => r.owner_id === person && isOpenOnCommitmentsPage(r, windows.get(r.company_id)!));
    const trigger = theirs.find((r) => dueIds.has(r.company_id));
    if (!trigger) continue;
    const today = localClock(now, tzOf(byId.get(trigger.company_id)!)).date;

    const reminder = buildReminder(theirs as ReminderCommitment[], today);
    if (!reminder) {
      summary.nothingToSay++;
      continue;
    }

    // Claim the day before sending: a second run finds the row.
    const { data: claimed, error: lErr } = await admin
      .from("push_reminder_runs")
      .upsert({ profile_id: person, kind: "daily_reminder", local_date: today }, { onConflict: "profile_id,kind,local_date", ignoreDuplicates: true })
      .select("profile_id");
    if (lErr) throw new Error(`writing push_reminder_runs: ${lErr.message}`);
    if (!claimed || claimed.length === 0) {
      summary.alreadySent++;
      continue;
    }

    summary.people++;
    const sent: PushOutcome = await sendPush(admin, person, "daily_reminder", reminder, { vapid: opts.vapid, send: opts.send });
    summary.sent += sent.sent;
    summary.gone += sent.gone;
    summary.failed += sent.failed;
  }

  // Keep the ledger short: a week is plenty to stop a repeat.
  await admin.from("push_reminder_runs").delete().lt("local_date", addDays(localClock(now, "UTC").date, -7));

  return summary;
}

export function reminderLine(s: DailyReminderSummary): string {
  return `${s.companies} companies at 8:00, ${s.people} reminded: ${s.sent} sent, ${s.gone} gone, ${s.failed} failed (${s.alreadySent} already sent today, ${s.nothingToSay} nothing to say)`;
}
