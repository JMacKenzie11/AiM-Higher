import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  summarizeFollowThrough,
  type FollowThroughSummary,
} from "@/lib/commitments/follow-through";

// The company's commitment facts, in one place (phase 2 of
// docs/aimee-accuracy-plan.md, A1).
//
// follow-through.ts owns the RULE: on time ÷ (on time + late + missed
// + open and past due). This owns the POPULATION, and every page, brief
// and Aimee read that shows a follow-through figure takes both from
// here. Before it, 23 places computed the figure, with six formulas
// and ten populations: the Commitments page read 94% where the
// dashboard read 88% for the same company on the same day, and the
// People list counted only commitments under a priority while the
// person page counted everything they own.
//
// The population, for every caller:
//   * one company, a window of weeks by week_ending, optionally one
//     owner or a set of owners;
//   * operational and issue-linked commitments count;
//   * soft-deleted and parked rows never count, and neither do the
//     recurring weeks of a deleted or parked commitment;
//   * a recurring commitment counts once per resolved week in the
//     window (commitment_occurrences), not as one open row. See
//     follow-through-rows.ts for the history of that.
//
// facts-guard.test.ts fails when code outside this folder and
// lib/commitments/follow-through*.ts computes the rate itself.

// What every figure says it is, so a page tooltip and Aimee's
// explanation are the same sentence.
export const FOLLOW_THROUGH = {
  name: "Follow-through",
  definition:
    "kept on time ÷ (kept on time + kept late + missed + still open past its due date); open commitments not yet due are left out",
} as const;

export type CommitmentFactRow = {
  status: string;
  // Null on a recurring week: a resolved week can never be overdue.
  due_date: string | null;
  week_ending: string;
  owner_id: string | null;
  // True for a resolved week of a recurring commitment.
  occurrence: boolean;
};

export type CommitmentScope = {
  companyId: string;
  window: { from: string; to: string };
  // One person, or several. Omit for the whole company.
  ownerIds?: readonly string[];
};

const PAGE = 1000;

// PostgREST caps a read at 1000 rows by default and says nothing when
// it does. A company's twelve weeks can pass that, so read in pages.
async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export async function loadCommitmentFacts(
  supabase: SupabaseClient,
  scope: CommitmentScope
): Promise<CommitmentFactRow[]> {
  const { companyId, window, ownerIds } = scope;
  if (ownerIds && ownerIds.length === 0) return [];

  const [commitments, occurrences] = await Promise.all([
    readAll<{
      status: string;
      due_date: string | null;
      week_ending: string;
      owner_id: string | null;
    }>((from, to) => {
      let q = supabase
        .from("commitments")
        .select("id, status, due_date, week_ending, owner_id")
        .eq("company_id", companyId)
        .gte("week_ending", window.from)
        .lte("week_ending", window.to)
        .is("deleted_at", null)
        .is("parked_at", null);
      if (ownerIds) q = q.in("owner_id", ownerIds as string[]);
      return q.order("id").range(from, to);
    }),
    // Scoped through the parent, since an occurrence carries no
    // company or owner of its own. The parent's deleted and parked
    // filters apply through the same embed.
    readAll<{
      status: string;
      week_ending: string;
      commitments: { owner_id: string | null } | null;
    }>((from, to) => {
      let q = supabase
        .from("commitment_occurrences")
        .select(
          "id, status, week_ending, commitments!inner(company_id, owner_id, deleted_at, parked_at)"
        )
        .eq("commitments.company_id", companyId)
        .is("commitments.deleted_at", null)
        .is("commitments.parked_at", null)
        .gte("week_ending", window.from)
        .lte("week_ending", window.to);
      if (ownerIds) q = q.in("commitments.owner_id", ownerIds as string[]);
      return q.order("id").range(from, to);
    }),
  ]);

  return [
    ...commitments.map((c) => ({
      status: c.status,
      due_date: c.due_date,
      week_ending: c.week_ending,
      owner_id: c.owner_id,
      occurrence: false,
    })),
    ...occurrences.map((o) => ({
      status: o.status,
      due_date: null,
      week_ending: o.week_ending,
      owner_id: o.commitments?.owner_id ?? null,
      occurrence: true,
    })),
  ];
}

export function followThrough(
  rows: readonly Pick<CommitmentFactRow, "status" | "due_date">[],
  todayIso: string
): FollowThroughSummary {
  return summarizeFollowThrough(rows, todayIso);
}

// The same summary per owner, per week, or any other key. Rows whose
// key is null (an unassigned commitment, for a per-owner split) are
// left out of every bucket but still count in the company's figure.
export function followThroughBy<K>(
  rows: readonly CommitmentFactRow[],
  key: (row: CommitmentFactRow) => K | null,
  todayIso: string
): Map<K, FollowThroughSummary> {
  const groups = new Map<K, CommitmentFactRow[]>();
  for (const row of rows) {
    const k = key(row);
    if (k === null) continue;
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  const out = new Map<K, FollowThroughSummary>();
  for (const [k, group] of groups) out.set(k, followThrough(group, todayIso));
  return out;
}
