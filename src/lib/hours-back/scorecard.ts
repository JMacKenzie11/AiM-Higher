// THE HOURS BACK SCORECARD ("Where does my week go?", /hours).
//
// A free tool for business owners, reached from the AiMS Hours Back
// landing page and from Kit emails. They tick the repetitive work in
// their week, set roughly how many hours a week each takes, and see the
// hours, the yearly cost, and their three biggest tasks. Every task
// starts unticked at zero, and the plan opens only once at least one
// has hours (Jason, 2026-12-03): no example answers.
//
// Shared by the page (client) and the actions (server): the server
// never trusts the page's totals and works them out again from the
// answers with these same functions.
//
// COPY RULES: everything here is shown to a prospect. It must not
// promise more than the landing page does (aims-institute.com/
// ai-consulting): the promise is time saved and time gained matching
// the investment in 90 days, measured at the hourly value agreed
// together; the first automation runs in the first week, starting with
// the quickest win. No other timelines, no hour guarantees.

export type TaskDef = { key: string; name: string; fix: string };

export const TASKS: readonly TaskDef[] = [
  { key: "retyping", name: "Retyping information from emails, forms and PDFs",
    fix: "An assistant that reads incoming emails, forms and PDFs and fills in your system. Your team only checks and approves." },
  { key: "copying", name: "Copying information from one system to another",
    fix: "A direct connection between the two systems, so the information moves on its own." },
  { key: "estimates", name: "Preparing estimates and quotes",
    fix: "An estimating assistant that turns call or site-visit notes into a priced, ready-to-send estimate, in your wording and with your rates." },
  { key: "quote_followup", name: "Following up on quotes",
    fix: "Follow-ups that go out on schedule for every open quote, and tell you who replied." },
  { key: "inbox", name: "Sorting and answering your inbox",
    fix: "An inbox assistant that sorts your email each morning, passes on what others can handle, and drafts your replies." },
  { key: "same_questions", name: "Answering the same questions from customers and staff",
    fix: "An assistant that knows your business and drafts answers to the questions you hear most." },
  { key: "reports", name: "Pulling together reports and numbers",
    fix: "A dashboard that pulls your numbers together and sends you a one-page summary every week." },
  { key: "team_updates", name: "Chasing your team for updates",
    fix: "Automatic check-ins that collect your team's updates and give you one list of what needs you." },
  { key: "meeting_notes", name: "Writing up meeting notes and action items",
    fix: "Notes and action items written up and sent to the right people after every meeting." },
  { key: "invoices", name: "Sending invoices and chasing payments",
    fix: "Invoices sent and reminders scheduled automatically, with a weekly list of who still owes you." },
  { key: "bookings", name: "Booking appointments and sending reminders",
    fix: "Confirmations and reminders sent on their own from the calendar you already use, so fewer no-shows." },
];

export const CUSTOM_FIX = "A fix designed around how your team does this today. We'll map it out together on the call.";

// "Time gained": what the freed hours are for.
export const OWN: readonly { key: string; label: string }[] = [
  { key: "direction", label: "Planning where the business is going" },
  { key: "numbers", label: "Reviewing the numbers and acting on them" },
  { key: "customers", label: "Time with your best customers" },
  { key: "coaching", label: "Coaching your key people" },
  { key: "how_to", label: "Writing down how things are done" },
  { key: "growth", label: "New products, markets or partners" },
  { key: "root_cause", label: "Fixing the problem that keeps coming back" },
];

export const DEFAULT_OWN = ["direction", "coaching", "how_to"];
export const DEFAULT_RATE = 50;
// Estimates only, and the page says so: about this share of each task
// comes off the team, over 50 working weeks.
export const SHARE_OFF = 0.7;
export const WEEKS_A_YEAR = 50;
export const MAX_HOURS = 40;
export const MAX_TASKS = 30;
export const MAX_NAME = 120;

export type TaskAnswer = { key: string; name: string; hours: number; on: boolean; custom?: boolean };
export type Answers = { tasks: TaskAnswer[]; rate: number; own: string[] };

export function defaultAnswers(): Answers {
  return {
    tasks: TASKS.map((t) => ({ key: t.key, name: t.name, hours: 0, on: false })),
    rate: DEFAULT_RATE,
    own: [...DEFAULT_OWN],
  };
}

export function roundHalf(n: number): number {
  return Math.round(n * 2) / 2;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// Whatever arrives from the page, made safe to store and to add up.
// Known tasks keep their own name (the page cannot rename them); added
// ones keep theirs, trimmed. Anything malformed is dropped, not fixed.
export function normaliseAnswers(input: unknown): Answers {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const known = new Map(TASKS.map((t) => [t.key, t]));
  const seen = new Set<string>();
  const tasks: TaskAnswer[] = [];
  for (const item of Array.isArray(raw.tasks) ? raw.tasks.slice(0, MAX_TASKS) : []) {
    if (!item || typeof item !== "object") continue;
    const t = item as Record<string, unknown>;
    const key = typeof t.key === "string" ? t.key.slice(0, 40) : "";
    if (!key || seen.has(key)) continue;
    const hours = Number(t.hours);
    if (!Number.isFinite(hours)) continue;
    const def = known.get(key);
    const name = def ? def.name : typeof t.name === "string" ? t.name.trim().slice(0, MAX_NAME) : "";
    if (!name) continue;
    seen.add(key);
    tasks.push({ key, name, hours: clamp(roundHalf(hours), 0, MAX_HOURS), on: t.on === true, ...(def ? {} : { custom: true }) });
  }
  const rate = Number(raw.rate);
  const ownKeys = new Set(OWN.map((o) => o.key));
  const own = Array.isArray(raw.own) ? [...new Set(raw.own.filter((k): k is string => typeof k === "string" && ownKeys.has(k)))] : [];
  return { tasks, rate: Number.isFinite(rate) ? clamp(Math.round(rate), 1, 1000) : DEFAULT_RATE, own };
}

export function taskHours(t: TaskAnswer): number {
  return t.on ? t.hours : 0;
}

export type Totals = {
  hours: number;
  yearlyCost: number;
  top: TaskAnswer[];
  topHours: number;
  hoursBack: number;
  yearlyBack: number;
};

export function totals(a: Answers): Totals {
  const hours = a.tasks.reduce((n, t) => n + taskHours(t), 0);
  const top = a.tasks.filter((t) => taskHours(t) > 0).sort((x, y) => taskHours(y) - taskHours(x)).slice(0, 3);
  const topHours = top.reduce((n, t) => n + taskHours(t), 0);
  const hoursBack = topHours * SHARE_OFF;
  return {
    hours,
    yearlyCost: hours * a.rate * WEEKS_A_YEAR,
    top,
    topHours,
    hoursBack,
    yearlyBack: hoursBack * a.rate * WEEKS_A_YEAR,
  };
}

// The plan needs something to plan: at least one ticked task with hours.
export function canFinish(a: Answers): boolean {
  return totals(a).hours > 0;
}

export function fixFor(t: TaskAnswer): string {
  return TASKS.find((d) => d.key === t.key)?.fix ?? CUSTOM_FIX;
}

export function oneDecimal(n: number): string {
  return (Math.round(n * 10) / 10).toLocaleString("en-US");
}

export function dollars(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}
