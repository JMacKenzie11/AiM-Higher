import { addDays } from "@/lib/dates";

// THE DAILY REMINDER'S WORDS (Jason, 2026-12-08). Pure: the person's open
// commitments and today's date in, the reminder out, or null when there
// is nothing to remind them of. The job that sends it is
// daily-reminder.ts; this decides only what it says.
//
// It triggers on two things, weekdays only:
//   * due today: an open commitment whose due date is today;
//   * still open the day after: one due on the previous working day.
//     The day after only: an older one counts in the total but never
//     triggers a reminder by itself (Needs attention handles those).
// A commitment due on a Saturday or Sunday is treated as due on Monday,
// and Friday's leftovers are nudged on Monday ("Still open from
// Friday").
//
// The reminder names up to three commitments, due-today first, each cut
// to about 40 characters so it fits a lock screen, then counts the rest
// of what is open. It carries the person's own commitment text and
// nothing else: it reads no conversation, note or call.

export type ReminderCommitment = {
  id: string;
  company_id: string;
  description: string;
  due_date: string; // YYYY-MM-DD
};

export type Reminder = {
  title: string;
  body: string;
  url: string;
  // Open and due today or earlier: the number on the app icon.
  badge: number;
};

export const REMINDER_TITLE = "Your commitments today";
const NAMED_AT_MOST = 3;
const NAME_LENGTH = 40;

// 0 Sunday .. 6 Saturday, for a calendar date.
function weekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

export function isWeekend(iso: string): boolean {
  const d = weekday(iso);
  return d === 0 || d === 6;
}

// A weekend due date is Monday's.
export function effectiveDueDate(iso: string): string {
  const d = weekday(iso);
  return d === 6 ? addDays(iso, 2) : d === 0 ? addDays(iso, 1) : iso;
}

// The working day before a weekday: Friday, for a Monday.
export function previousWorkingDay(iso: string): string {
  return weekday(iso) === 1 ? addDays(iso, -3) : addDays(iso, -1);
}

export function shorten(text: string, max = NAME_LENGTH): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const atWord = cut.lastIndexOf(" ");
  return `${(atWord > max * 0.6 ? cut.slice(0, atWord) : cut).replace(/[\s,.;:-]+$/, "")}…`;
}

export function buildReminder(open: readonly ReminderCommitment[], today: string): Reminder | null {
  if (isWeekend(today)) return null;
  const yesterday = previousWorkingDay(today);
  const byDue = [...open].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id.localeCompare(b.id));
  const dueToday = byDue.filter((c) => effectiveDueDate(c.due_date) === today);
  const stillOpen = byDue.filter((c) => effectiveDueDate(c.due_date) === yesterday);
  if (dueToday.length === 0 && stillOpen.length === 0) return null;

  // Up to three names across both lists, due-today first.
  const namedToday = dueToday.slice(0, NAMED_AT_MOST);
  const namedOpen = stillOpen.slice(0, NAMED_AT_MOST - namedToday.length);
  const others = open.length - namedToday.length - namedOpen.length;

  const parts: string[] = [];
  if (namedToday.length > 0) parts.push(`Due today: ${namedToday.map((c) => shorten(c.description)).join(", ")}.`);
  if (namedOpen.length > 0) {
    const from = weekday(today) === 1 ? "Friday" : "yesterday";
    parts.push(`Still open from ${from}: ${namedOpen.map((c) => shorten(c.description)).join(", ")}.`);
  }
  if (others > 0) parts.push(`${others} other open commitment${others === 1 ? "" : "s"}.`);

  // The link names the company of the first commitment it names, so a
  // Coach or admin not in that company is offered the switch rather
  // than sent to pick one (commitments/OtherCompanyNotice).
  const only = open.length === 1 ? open[0] : null;
  const first = only ?? namedToday[0] ?? namedOpen[0];
  const qs = only
    ? new URLSearchParams({ open: only.id, company: only.company_id })
    : new URLSearchParams({ owner: "me", company: first.company_id });
  return {
    title: REMINDER_TITLE,
    body: parts.join(" "),
    url: `/commitments?${qs.toString()}`,
    badge: open.filter((c) => effectiveDueDate(c.due_date) <= today).length,
  };
}
