import "server-only";

import { assertCompanyAccess, getEffectiveCompanyId } from "@/lib/admin/scope";
import type { Profile, Role } from "@/lib/types";

// Shared permission primitives. Every server action + page loader used
// to redefine these locally with tiny drift between copies; the risk
// there is a policy divergence that silently opens or closes access.
// Keep one source of truth and let the callers stay short.

// SessionProfileLike is the minimum a permission helper needs. Guide
// and portfolio callers must also expose their assignment lists so
// isAdminForCompany can stay synchronous — the assignments are loaded
// once at session resolution and travel with the profile from there.
export type SessionProfileLike = Pick<Profile, "id" | "role" | "company_id"> & {
  guide_company_ids?: readonly string[];
  portfolio_company_ids?: readonly string[];
  // The assignments a system admin has switched on as company admin
  // (0245). A subset of portfolio_company_ids.
  portfolio_admin_company_ids?: readonly string[];
};

/**
 * true if the session role is system_admin, OR the session is a
 * company_admin scoped to the given company, OR the session is an
 * aims_guide whose assignments include the given company, OR the
 * session is a portfolio_admin whose assignments include it. Owner-
 * level checks are NOT included — combine with an owner check when
 * you need "admin or owner".
 *
 * THE PORTFOLIO BRANCH IS PER-COMPANY, and since 0245 it is the
 * company admin SWITCH, not the assignment. An assignment alone lets a
 * portfolio admin read the company and keep its own work (0246); a
 * system admin switching it on makes them that company's admin there
 * (Jason, 2026-09-29). Instance-wide reach is a different question,
 * answered by canViewCompany below.
 *
 * RLS SAYS THE SAME: is_content_admin_for() (0245) admits a portfolio
 * admin only where the switch is on. Before 0245 the database admitted
 * every assigned portfolio admin through is_admin_for(), and this
 * helper agreed; both now follow the switch.
 */
export function isAdminForCompany(
  profile: SessionProfileLike,
  companyId: string
): boolean {
  const role: Role = profile.role;
  if (role === "system_admin") return true;
  if (role === "company_admin") return profile.company_id === companyId;
  if (role === "aims_guide") {
    return (profile.guide_company_ids ?? []).includes(companyId);
  }
  if (role === "portfolio_admin") {
    return (profile.portfolio_admin_company_ids ?? []).includes(companyId);
  }
  return false;
}

/**
 * The roles that can hold a company's admin powers somewhere: the
 * first door of a company admin action, before the per-company check.
 *
 * A switched-on portfolio admin is that company's admin and may do
 * everything its company_admin can (Jason, 2026-11-09), so the role is
 * on this list. Passing requireRole(COMPANY_ADMIN_ROLES) answers only
 * "could this caller be an admin anywhere". The company is decided
 * after it: by isAdminForCompany in the action, or by RLS, whose
 * content write rules call is_content_admin_for() (0245) and admit
 * an assigned guide and a switched-on portfolio admin only. An
 * action that writes through the service-role client has no RLS
 * behind it and MUST ask isAdminForCompany itself.
 */
export const COMPANY_ADMIN_ROLES: Role[] = [
  "system_admin",
  "company_admin",
  "aims_guide",
  "portfolio_admin",
];

/**
 * true if the caller may start a coaching conversation about this
 * person: the Coach button, the action that starts one, and the page
 * that lists them all ask this (open data, phase E; Jason 2026-10-01).
 *
 * Anyone in the person's company, whatever their role, and anyone
 * isAdminForCompany admits there: a system admin, an assigned guide,
 * a portfolio admin switched on as that company's admin (decision 5).
 * Never about yourself (that is Ask Aimee), and never about someone
 * with no company.
 *
 * RLS SAYS THE SAME: the about branch of coaching_conversations_insert
 * (0261), which also checks the subject is in the conversation's
 * company.
 */
export function canCoachAbout(
  profile: SessionProfileLike,
  subject: { id: string; company_id: string | null }
): boolean {
  if (!subject.company_id || subject.id === profile.id) return false;
  if (profile.company_id === subject.company_id) return true;
  return isAdminForCompany(profile, subject.company_id);
}

/**
 * true if the caller is a facilitator and this is their own company
 * (0321; Jason, 2026-11-06). A facilitator works everyone's
 * commitments and the Critical Success Factors, and nothing else an
 * admin does: never people, the plan, the chart or settings.
 *
 * RLS SAYS THE SAME: is_facilitator_for() in the facilitator rules on
 * commitments, commitment_occurrences, success_measures and
 * success_measure_entries.
 */
export function isFacilitatorFor(
  profile: SessionProfileLike,
  companyId: string
): boolean {
  return profile.role === "facilitator" && profile.company_id === companyId;
}

/**
 * true if the caller may work the TEAM's commitments and Critical
 * Success Factors here: create for anyone, resolve, reschedule,
 * reassign, edit and delete commitments; record any week's values and
 * author measures. Everyone isAdminForCompany admits, and a
 * facilitator in their own company.
 *
 * Use it only on those two surfaces. Everywhere else a facilitator is
 * a team member, and the admin checks stay isAdminForCompany.
 */
export function worksTeamIn(
  profile: SessionProfileLike,
  companyId: string
): boolean {
  return isAdminForCompany(profile, companyId) || isFacilitatorFor(profile, companyId);
}

/**
 * true if the session role is portfolio_admin, whatever they are
 * assigned to.
 *
 * Deliberately NOT folded into isAdminForCompany, and the reason
 * survived the arrival of assignments intact. That helper answers
 * "may this caller WRITE here", which for this role is now a
 * per-company question with an answer that is usually no: instance-
 * wide reach plus a closed list of administrative writes on the
 * container is what the ROLE carries, and content writes come only
 * from an assignment row. Folding the two together would light up
 * every edit button on every content surface for companies the
 * caller holds no assignment for — an affordance that lies, and one
 * RLS would then refuse.
 */
export function isPortfolioAdmin(profile: Pick<Profile, "role">): boolean {
  return profile.role === "portfolio_admin";
}

/**
 * true if the caller may VIEW the given company.
 *
 * The read counterpart of isAdminForCompany. Everyone that helper
 * admits, plus portfolio_admin for any company on the instance —
 * their scope is the instance, so there is no per-company condition
 * to check here. There IS an assignment table now (0199), and this
 * function still does not consult it: reads were never what it
 * gated, and an assignment is about writing.
 *
 * Use this for page-level access gates. Use isAdminForCompany for
 * anything that decides whether a write is offered.
 */
export function canViewCompany(
  profile: SessionProfileLike,
  companyId: string
): boolean {
  if (profile.role === "portfolio_admin") return true;
  return isAdminForCompany(profile, companyId);
}

/**
 * true if the caller may own work in this company: add a commitment of
 * their own, and keep the rows they own. A member of the company,
 * anyone isAdminForCompany admits there, or a guide or portfolio admin
 * assigned to it. An unassigned portfolio admin reads every company and
 * owns work in none, so the add rows are hidden from them.
 *
 * RLS SAYS THE SAME: the owner rules on commitments (0246) admit the
 * owner when auth_company_id() = company_id or
 * is_assigned_to_company(); the admin rules cover the rest.
 */
export function canOwnWorkIn(
  profile: SessionProfileLike,
  companyId: string
): boolean {
  if (profile.company_id === companyId) return true;
  if (isAdminForCompany(profile, companyId)) return true;
  return (profile.portfolio_company_ids ?? []).includes(companyId);
}

// May this person work in this company at all: their own company, or one
// they may view (an admin, an assigned guide, a portfolio admin). For a
// conversation that names its company instead of the current scope.
export function mayUseCompany(profile: SessionProfileLike, companyId: string): boolean {
  return profile.company_id === companyId || canViewCompany(profile, companyId);
}

/**
 * Standard "admin OR owner" check used by every commitment write path.
 * The row must expose `company_id` and `owner_id` (which may be null
 * for unassigned commitments extracted from meeting transcripts).
 * Null owners are treated as writable by admins only; team members
 * claim an unassigned commitment through a dedicated action, which
 * mirrors the commitments_claim_unassigned RLS policy.
 */
export function canWriteOwnedRow(
  profile: SessionProfileLike,
  row: { company_id: string; owner_id: string | null }
): boolean {
  if (worksTeamIn(profile, row.company_id)) return true;
  if (row.owner_id === null) return false;
  return row.owner_id === profile.id;
}

/**
 * Guard for transcript-source management (Google Drive folders and
 * future providers). System admins have unconditional access.
 * Company admins and aims_guides are admitted so they can set up
 * transcripts for their own company / the companies they coach;
 * whether a specific company is theirs is checked separately (via
 * isAdminForCompany) at the action layer. Every caller reads through
 * this so the policy stays in one spot.
 */
export function transcriptSourcesAllowed(
  profile: Pick<Profile, "role">
): boolean {
  return (
    profile.role === "system_admin" ||
    profile.role === "aims_guide" ||
    profile.role === "company_admin" ||
    // A portfolio admin a system admin switched on as a company's
    // admin sets up its transcripts like its company_admin (Jason,
    // 2026-12-11). Which company is still isAdminForCompany's call,
    // and that admits them only where they are switched on.
    profile.role === "portfolio_admin"
  );
}

/**
 * Resolve the company_id to write against. Precedence:
 *   1. system_admin or aims_guide with an explicit form value → use it
 *      (cross-company writes on behalf of a specific company)
 *   2. system_admin or aims_guide with a scope cookie → use it
 *   3. everyone else → their profile.company_id
 * Returns null when we can't determine one — caller should surface a
 * message rather than silently insert against the wrong company.
 *
 * Async because the sysadmin / guide fallback reads the HTTP-only
 * scope cookie.
 */
export async function scopedCompanyId(
  session: { profile: SessionProfileLike },
  formCompanyId: string
): Promise<string | null> {
  const role = session.profile.role;
  let resolved: string | null;
  if (
    role === "system_admin" ||
    role === "aims_guide" ||
    role === "portfolio_admin"
  ) {
    if (formCompanyId) {
      resolved = formCompanyId;
    } else {
      // None of the three cross-company roles has a primary
      // company_id; fall through to the scope cookie via the shared
      // resolver.
      resolved = await getEffectiveCompanyId(session);
    }
  } else {
    resolved = session.profile.company_id;
  }
  // Belt-and-suspenders backstop. For sysadmins this is a no-op; for
  // guides it enforces the target is in their assignments; for
  // company users it enforces the resolved value equals their own
  // company_id. Throws CrossTenantAccessError on violation so a
  // regression fails loud instead of quietly returning wrong-tenant
  // scope.
  if (resolved !== null) {
    assertCompanyAccess(
      {
        profile: {
          ...session.profile,
          guide_company_ids: session.profile.guide_company_ids ?? [],
        },
      },
      resolved
    );
  }
  return resolved;
}
