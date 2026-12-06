// WHICH PRIORITIES A COMMITMENT CAN BE LINKED TO (Jason, 2026-12-05).
//
// The open quarter's priorities that are still open: not archived and
// not marked complete. A finished priority is not somewhere new work
// goes. Grouped by what each sits under, in the plan's own order
// (focus areas as they are dragged on /plan, each one's goals, then
// its direct priorities, then goals and priorities on their own), and
// A to Z inside a group. Ungrouped and in no order, Benson Seafood's
// list was a wall of sixteen to read.
//
// The one rule for every picker that links a commitment to a priority:
// Commitments, the dashboard, Issues, a meeting's suggested
// commitments, Aimee's commitment drafts and Goals & Priorities. The
// work drawer's selects show the groups; the searchable pickers show
// the same list flat, still in this order. A commitment already
// linked to a priority that has since been completed keeps its link:
// its label comes from the commitment, not from this list.

import type { Priority } from "@/lib/types";

export type LinkablePriority = Pick<Priority, "id" | "title"> & {
  // What it sits under: "Focus area › Goal", a focus area, a goal, or
  // null for a priority linked to neither.
  group: string | null;
};

type Row = { id: string; title: string; sort_order: number | null; created_at: string };
type GoalRow = Row & { sfa_id: string | null };
type PriorityRow = { id: string; title: string; annual_goal_id: string | null; sfa_id: string | null };

// Under the caller's own session, so RLS decides what they see.
export async function loadLinkablePriorities(
  // Any Supabase client; the reads are the same under every session.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  quarterId: string
): Promise<LinkablePriority[]> {
  const [sfaRes, goalRes, priorityRes] = await Promise.all([
    supabase
      .from("strategic_focus_areas")
      .select("id, title, sort_order, created_at")
      .eq("company_id", companyId)
      .eq("archived", false)
      .order("sort_order")
      .order("created_at"),
    supabase
      .from("annual_goals")
      .select("id, title, sfa_id, sort_order, created_at")
      .eq("company_id", companyId)
      .eq("archived", false)
      .order("sort_order")
      .order("created_at"),
    supabase
      .from("priorities")
      .select("id, title, annual_goal_id, sfa_id")
      .eq("company_id", companyId)
      .eq("quarter_id", quarterId)
      .eq("archived", false)
      .neq("status", "complete"),
  ]);
  return groupLinkablePriorities(
    (sfaRes.data ?? []) as Row[],
    (goalRes.data ?? []) as GoalRow[],
    (priorityRes.data ?? []) as PriorityRow[]
  );
}

// Pure, so the order is tested without a database.
export function groupLinkablePriorities(
  sfas: Row[],
  goals: GoalRow[],
  priorities: PriorityRow[]
): LinkablePriority[] {
  const sfaById = new Map(sfas.map((s) => [s.id, s]));
  const goalById = new Map(goals.map((g) => [g.id, g]));

  // Each group's place, in the plan's order. An archived parent is not
  // a parent (as on /plan): its priorities fall to the last group.
  const slots: string[] = [];
  const label = new Map<string, string | null>();
  const add = (key: string, text: string | null) => {
    slots.push(key);
    label.set(key, text);
  };
  for (const sfa of sfas) {
    for (const goal of goals.filter((g) => g.sfa_id === sfa.id)) {
      add(`goal:${goal.id}`, `${sfa.title} › ${goal.title}`);
    }
    add(`sfa:${sfa.id}`, sfa.title);
  }
  for (const goal of goals.filter((g) => !g.sfa_id || !sfaById.has(g.sfa_id))) {
    add(`goal:${goal.id}`, goal.title);
  }
  add("none", null);

  const slotOf = (p: PriorityRow): string => {
    if (p.annual_goal_id && goalById.has(p.annual_goal_id)) return `goal:${p.annual_goal_id}`;
    if (p.sfa_id && sfaById.has(p.sfa_id)) return `sfa:${p.sfa_id}`;
    return "none";
  };

  const out: LinkablePriority[] = [];
  for (const key of slots) {
    const inSlot = sortByTitle(priorities.filter((p) => slotOf(p) === key));
    for (const p of inSlot) out.push({ id: p.id, title: p.title, group: label.get(key) ?? null });
  }
  return out;
}

// Letters before case: "Just do" and "Just Do" sit together. Numbers
// count as numbers ("2 distributors" before "10 people").
export function sortByTitle<T extends { title: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true })
  );
}

// For a <select>: runs of the same group, in order, each with its
// priorities. Groups never interleave, since the list arrives grouped.
export function priorityGroups<T extends { group?: string | null }>(
  options: T[]
): Array<{ group: string | null; options: T[] }> {
  const out: Array<{ group: string | null; options: T[] }> = [];
  for (const o of options) {
    const g = o.group ?? null;
    const last = out[out.length - 1];
    if (last && last.group === g) last.options.push(o);
    else out.push({ group: g, options: [o] });
  }
  return out;
}
