import type { SupabaseClient } from "@supabase/supabase-js";

// A company's people, for every list that means "who works here": its
// chart, its scorecard and plan owners, its dashboard, Aimee's view of
// the team, the meeting email.
//
// Its own people (profiles.company_id) AND every portfolio admin a
// system admin switched on as its admin on the Portfolio page. Jason,
// 2026-12-11: a portfolio admin added as a company's admin works
// exactly like a company admin added in the company. Reading
// `.eq("company_id", id)` instead leaves them off, because their
// company_id names at most one company.
//
// company_members (0348) is security invoker: the caller's own read
// rules still decide which rows come back. Chain .select(), filters
// and .order() on it as on .from("profiles").
export function companyMembers(
  db: SupabaseClient,
  companyId: string,
  options?: { count?: "exact"; head?: boolean }
) {
  return db.rpc("company_members", { p_company_id: companyId }, options);
}
