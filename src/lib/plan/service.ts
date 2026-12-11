import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { indexBy } from "@/lib/utils";
import type {
  AnnualGoal,
  AnnualGoalProgressRow,
  Priority,
  PriorityProgressRow,
  Profile,
  SfaProgressRow,
  StrategicFocusArea,
} from "@/lib/types";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { bucketCascadeChildren } from "./cascade-shape";
import { companyMembers } from "@/lib/people/members";

// Cascade read model for /plan. A focus area, goal or priority opens
// in the work drawer from this same cascade (2026-12-05); the detail
// pages' own loaders went with the pages.
// One query per level (server-side RLS scopes to the caller's company),
// then stitched in memory. Priorities are filtered by the selected
// quarter so unrelated quarters' priorities don't leak into the view.

export type CascadePriority = Priority & {
  percent: number | null;
  kept_count: number;
  open_count: number;
  missed_count: number;
  carried_count: number;
  owner: Pick<Profile, "id" | "full_name"> | null;
};

export type CascadeGoal = AnnualGoal & {
  percent: number | null;
  priorities: CascadePriority[];
  owner: Pick<Profile, "id" | "full_name"> | null;
};

export type CascadeSfa = StrategicFocusArea & {
  percent: number | null;
  goals: CascadeGoal[];
  // Priorities hanging straight off the focus area, with no goal in
  // between (migration 0209). They are PEERS of `goals`, not a
  // lesser kind of child: `sfa_progress` averages both one-each, and
  // /plan renders them at the same indent.
  priorities: CascadePriority[];
  sponsor: Pick<Profile, "id" | "full_name"> | null;
};

export type Cascade = {
  sfas: CascadeSfa[];
  orphanGoals: CascadeGoal[];
  orphanPriorities: CascadePriority[];
};

export async function getCascade(
  companyId: string,
  quarterId: string | null
): Promise<Cascade> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const [sfaRes, goalRes, priorityRes, profileRes] = await Promise.all([
    supabase
      .from("strategic_focus_areas")
      .select("*")
      .eq("company_id", companyId)
      .eq("archived", false)
      .order("sort_order")
      .order("created_at"),
    supabase
      .from("annual_goals")
      .select("*")
      .eq("company_id", companyId)
      .eq("archived", false)
      .order("sort_order")
      .order("created_at"),
    quarterId
      ? supabase
          .from("priorities")
          .select("*")
          .eq("company_id", companyId)
          .eq("archived", false)
          .eq("quarter_id", quarterId)
          // Earliest due date first — priorities without a due date
          // sort last, then sort_order/created_at as tiebreakers.
          .order("due_date", { ascending: true, nullsFirst: false })
          .order("sort_order")
          .order("created_at")
      : Promise.resolve({ data: [] as Priority[], error: null }),
    companyMembers(supabase, companyId).select("id, full_name"),
  ]);

  const sfas = (sfaRes.data ?? []) as StrategicFocusArea[];
  const goals = (goalRes.data ?? []) as AnnualGoal[];
  const priorities = (priorityRes.data ?? []) as Priority[];
  const people = (profileRes.data ?? []) as Pick<Profile, "id" | "full_name">[];
  const peopleById = indexBy(people, (p) => p.id);

  // Progress views cover the whole company; filter to what's on screen.
  const priorityIds = priorities.map((p) => p.id);
  const goalIds = goals.map((g) => g.id);
  const sfaIds = sfas.map((s) => s.id);

  const [priorityProgressRes, goalProgressRes, sfaProgressRes] =
    await Promise.all([
      priorityIds.length > 0
        ? supabase
            .from("priority_progress")
            .select("*")
            .in("priority_id", priorityIds)
        : Promise.resolve({ data: [] as PriorityProgressRow[], error: null }),
      goalIds.length > 0
        ? supabase
            .from("annual_goal_progress")
            .select("*")
            .in("annual_goal_id", goalIds)
        : Promise.resolve({ data: [] as AnnualGoalProgressRow[], error: null }),
      sfaIds.length > 0
        ? supabase.from("sfa_progress").select("*").in("sfa_id", sfaIds)
        : Promise.resolve({ data: [] as SfaProgressRow[], error: null }),
    ]);

  const priorityProgressById = indexBy(
    (priorityProgressRes.data ?? []) as PriorityProgressRow[],
    (row) => row.priority_id
  );
  const goalProgressById = indexBy(
    (goalProgressRes.data ?? []) as AnnualGoalProgressRow[],
    (row) => row.annual_goal_id
  );
  const sfaProgressById = indexBy(
    (sfaProgressRes.data ?? []) as SfaProgressRow[],
    (row) => row.sfa_id
  );

  // ---- Priorities enriched ----
  const cascadePriorities: CascadePriority[] = priorities.map((p) => {
    const pp = priorityProgressById.get(p.id);
    return {
      ...p,
      percent: pp?.percent ?? null,
      kept_count: pp?.kept_count ?? 0,
      open_count: pp?.open_count ?? 0,
      missed_count: pp?.missed_count ?? 0,
      carried_count: pp?.carried_count ?? 0,
      owner: p.owner_id ? peopleById.get(p.owner_id) ?? null : null,
    };
  });

  // ---- Where each row renders ----
  // The rules live in cascade-shape.ts, pure and tested: peers under
  // a focus area, one parent each, and anything whose parent is off
  // screen falls to the standalone sections.
  const buckets = bucketCascadeChildren(sfas, goals, cascadePriorities);

  const cascadeGoals: CascadeGoal[] = goals.map((g) => ({
    ...g,
    percent: goalProgressById.get(g.id)?.percent ?? null,
    owner: g.owner_id ? peopleById.get(g.owner_id) ?? null : null,
    priorities: buckets.prioritiesByGoal.get(g.id) ?? [],
  }));
  // The buckets were built from the SAME `goals` array these came
  // from, so every id in them is present here.
  const goalById = indexBy(cascadeGoals, (g) => g.id);
  const enriched = (rows: typeof goals) =>
    rows.flatMap((g) => {
      const found = goalById.get(g.id);
      return found ? [found] : [];
    });

  const cascadeSfas: CascadeSfa[] = sfas.map((s) => ({
    ...s,
    percent: sfaProgressById.get(s.id)?.percent ?? null,
    sponsor: s.sponsor_id ? peopleById.get(s.sponsor_id) ?? null : null,
    goals: enriched(buckets.goalsBySfa.get(s.id) ?? []),
    priorities: buckets.prioritiesBySfa.get(s.id) ?? [],
  }));

  const orphanGoals = enriched(buckets.orphanGoals);
  const orphanPriorities = buckets.orphanPriorities;

  return {
    sfas: cascadeSfas,
    orphanGoals,
    orphanPriorities,
  };
}

export type BulkResetImpact = {
  sfaCount: number;
  goalCount: number;
  priorityCount: number;
};

export async function getBulkResetImpact(
  companyId: string
): Promise<BulkResetImpact> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const [sfa, goal, priority] = await Promise.all([
    supabase
      .from("strategic_focus_areas")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("archived", false),
    supabase
      .from("annual_goals")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("archived", false),
    supabase
      .from("priorities")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("archived", false),
  ]);
  return {
    sfaCount: sfa.count ?? 0,
    goalCount: goal.count ?? 0,
    priorityCount: priority.count ?? 0,
  };
}
