import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { processStatus, type ProcessFacts, type ProcessStatus } from "./status";
import { companyMembers } from "@/lib/people/members";

type Db = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const DAY = 86400000;

// The facts behind the AiMS process map, read through the caller's own
// client (the same rows the rest of AiMS Implementation reads). Counts
// only, run together. Commitments kept: of those due in the last eight
// weeks (not deleted, not parked), the share marked done. Nothing marks a
// commitment missed (by decision), so kept / (kept + missed) would always
// read 100%.
export async function loadProcessStatus(supabase: Db, companyId: string, now = new Date()): Promise<ProcessStatus> {
  const since = new Date(now.getTime() - 56 * DAY);
  const sinceIso = since.toISOString();
  const sinceDay = sinceIso.slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const count = (r: { count: number | null }) => r.count ?? 0;
  const [people, functions, meetings, focusAreas, goals, quarters, due] = await Promise.all([
    companyMembers(supabase, companyId, { count: "exact", head: true }).select("id").eq("status", "active"),
    supabase.from("functions").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("archived", false),
    // meetings-kind: team meetings only; a coaching call is not the weekly rhythm.
    supabase
      .from("meetings")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("kind", "team")
      .eq("status", "complete")
      .gte("created_at", sinceIso),
    supabase.from("strategic_focus_areas").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("archived", false),
    supabase.from("annual_goals").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("archived", false),
    supabase.from("quarters").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("status", "closed"),
    supabase
      .from("commitments")
      .select("status")
      .eq("company_id", companyId)
      .is("deleted_at", null)
      .is("parked_at", null)
      .gte("due_date", sinceDay)
      .lte("due_date", today)
      .limit(2000),
  ]);
  const dueRows = (due.data ?? []) as Array<{ status: string }>;
  const kept = dueRows.filter((r) => r.status === "kept_on_time" || r.status === "kept_late").length;
  const facts: ProcessFacts = {
    people: count(people),
    functions: count(functions),
    meetingsLast8Weeks: count(meetings),
    keptPct: dueRows.length > 0 ? (kept / dueRows.length) * 100 : null,
    focusAreas: count(focusAreas),
    goals: count(goals),
    quartersClosed: count(quarters),
  };
  return processStatus(facts);
}
