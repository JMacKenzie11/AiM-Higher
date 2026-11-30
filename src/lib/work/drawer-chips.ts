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
  status: "open" | "kept_on_time" | "kept_late" | "missed";
  due_date: string;
  due_date_defaulted: boolean;
  parked_at: string | null;
  is_ongoing: boolean;
  owner: { full_name: string } | null;
  priority: { title: string } | null;
  issue: { title: string } | null;
  functionalArea: { title: string } | null;
};

export function commitmentChips(c: CommitmentFacts, todayIso: string): Chip[] {
  const chips: Chip[] = [];
  if (c.parked_at) chips.push({ label: "Parked", tone: "plain" });
  else if (c.status === "kept_on_time") chips.push({ label: "Kept", tone: "good" });
  else if (c.status === "kept_late") chips.push({ label: "Kept late", tone: "good" });
  else if (c.status === "missed") chips.push({ label: "Missed", tone: "late" });
  else {
    const days = dayNumber(todayIso) - dayNumber(c.due_date);
    if (days > 0) chips.push({ label: `${days} ${days === 1 ? "day" : "days"} overdue`, tone: "late" });
    else if (days === 0) chips.push({ label: "Due today", tone: "lime" });
    else if (c.due_date_defaulted) chips.push({ label: "By next meeting", tone: "plain" });
    else chips.push({ label: `Due ${shortDate(c.due_date)}`, tone: "plain" });
  }
  if (c.is_ongoing) chips.push({ label: "Weekly", tone: "plain" });
  chips.push({ label: c.owner?.full_name ?? "Unassigned", tone: "plain" });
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
