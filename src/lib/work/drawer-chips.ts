// THE FACTS IN A DRAWER'S HEADER (Jason, 2026-11-29: the drawer mock's
// chips, starting with commitments and issues). The few things you
// want before reading the form: is it late, whose is it, what is it
// for. Pure, so the wording and the dates are tested.

export type ChipTone = "plain" | "late" | "good" | "lime";
export type Chip = { label: string; tone: ChipTone };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayNumber(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}

export function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

export type CommitmentFacts = {
  status: "open" | "kept_on_time" | "kept_late" | "missed" | "closed_with_issue";
  due_date: string;
  due_date_defaulted: boolean;
  parked_at: string | null;
  is_ongoing: boolean;
  owner_id?: string | null;
  owner: { full_name: string } | null;
  priority: { title: string } | null;
  issue: { title: string } | null;
  functionalArea: { title: string } | null;
};

// The owner as the drawer names them. An owner_id whose person can no
// longer be read (they left the team) is not "Unassigned": somebody
// still holds it.
export function ownerLabel(c: { owner_id?: string | null; owner: { full_name: string } | null }): string {
  if (c.owner) return c.owner.full_name;
  return c.owner_id ? "Someone no longer on the team" : "Unassigned";
}

export function commitmentChips(c: CommitmentFacts, todayIso: string): Chip[] {
  const chips: Chip[] = [];
  if (c.parked_at) chips.push({ label: "Parked", tone: "plain" });
  else if (c.status === "kept_on_time") chips.push({ label: "Kept", tone: "good" });
  else if (c.status === "kept_late") chips.push({ label: "Kept late", tone: "good" });
  else if (c.status === "missed") chips.push({ label: "Missed", tone: "late" });
  else if (c.status === "closed_with_issue") chips.push({ label: "Closed with the issue", tone: "plain" });
  else {
    const days = dayNumber(todayIso) - dayNumber(c.due_date);
    if (days > 0) chips.push({ label: `${days} ${days === 1 ? "day" : "days"} overdue`, tone: "late" });
    else if (days === 0) chips.push({ label: "Due today", tone: "lime" });
    else if (c.due_date_defaulted) chips.push({ label: "By next meeting", tone: "plain" });
    else chips.push({ label: `Due ${shortDate(c.due_date)}`, tone: "plain" });
  }
  if (c.is_ongoing) chips.push({ label: "Weekly", tone: "plain" });
  chips.push({ label: ownerLabel(c), tone: "plain" });
  const link = c.priority?.title ?? (c.issue ? `Issue: ${c.issue.title}` : null) ?? c.functionalArea?.title ?? null;
  if (link) chips.push({ label: link, tone: "plain" });
  return chips;
}

export type IssueFacts = {
  status: "open" | "resolved";
  source_meeting_id: string | null;
  resolved_at: string | null;
  commitments: Array<{ status: string; parked_at: string | null; deleted_at?: string | null }>;
};

export function issueChips(i: IssueFacts): Chip[] {
  const chips: Chip[] = [];
  if (i.status === "resolved") chips.push({ label: i.resolved_at ? `Resolved ${shortDate(i.resolved_at)}` : "Resolved", tone: "good" });
  else chips.push({ label: "Open", tone: "lime" });
  chips.push({ label: i.source_meeting_id ? "From a meeting" : "Added by hand", tone: "plain" });
  const open = i.commitments.filter((c) => c.status === "open" && !c.parked_at && !c.deleted_at).length;
  chips.push({ label: open === 0 ? "No open commitments" : `${open} open ${open === 1 ? "commitment" : "commitments"}`, tone: "plain" });
  return chips;
}

// A function: who is in the seat, what it reports to, and how much is
// written down for it (the chart's function drawer).
export type FunctionFacts = {
  seatHolder: { full_name: string } | null;
  parent: { title: string } | null;
  children: unknown[];
  roles: unknown[];
};

export function functionChips(f: FunctionFacts): Chip[] {
  const chips: Chip[] = [];
  chips.push(f.seatHolder ? { label: `Seat: ${f.seatHolder.full_name}`, tone: "plain" } : { label: "Seat empty", tone: "late" });
  chips.push({ label: f.parent ? `Reports to ${f.parent.title}` : "Top of the chart", tone: "plain" });
  const r = f.roles.length;
  chips.push({ label: r === 0 ? "No responsibilities yet" : `${r} ${r === 1 ? "responsibility" : "responsibilities"}`, tone: "plain" });
  if (f.children.length > 0) chips.push({ label: `${f.children.length} under it`, tone: "plain" });
  return chips;
}

// A critical success factor: how often, the target, and how the last
// weeks it was due have gone (the measures drawer).
export type MeasureFacts = {
  functionTitle: string;
  frequencyLabel: string;
  target: string | null;
  cells: Array<{ expected: boolean; status: "good" | "off" | "unlogged" | "no_target"; weekEnding: string }>;
};

export function measureChips(m: MeasureFacts, todayIso: string): Chip[] {
  const chips: Chip[] = [{ label: m.functionTitle, tone: "plain" }, { label: m.frequencyLabel, tone: "plain" }];
  chips.push({ label: m.target ? `Target ${m.target}` : "No target", tone: "plain" });
  // The weeks it was due, newest first, up to this week.
  const due = m.cells.filter((c) => c.expected && c.weekEnding.slice(0, 10) <= addDays(todayIso, 6)).reverse();
  const logged = due.filter((c) => c.status !== "unlogged");
  if (!m.target || logged.length === 0) return chips;
  const latest = logged[0];
  if (latest.status === "off") chips.push({ label: "Off target last time", tone: "late" });
  else if (latest.status === "good") {
    let run = 0;
    for (const c of logged) {
      if (c.status !== "good") break;
      run += 1;
    }
    chips.push({ label: run === 1 ? "On target last time" : `On target ${run} times running`, tone: "good" });
  }
  return chips;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
