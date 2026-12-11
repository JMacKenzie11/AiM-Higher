import Link from "next/link";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { getPeopleRoster } from "@/lib/people/service";
import { ProgressBar } from "@/components/plan/ProgressBar";
import { PageShell } from "@/components/ui/PageShell";
import { canCoachAbout, isAdminForCompany } from "@/lib/auth/permissions";
import { listRoleDescriptions } from "@/lib/role-descriptions/roles-list";
import { leadsAnyFunction } from "@/lib/practices/function-leads";
import { RoleDescriptionsCard } from "@/components/role-descriptions/RoleDescriptionsCard";
import { InviteForm } from "../admin/companies/[id]/InviteForm";
import { RowActionsMenu } from "./RowActionsMenu";
import type { Profile } from "@/lib/types";
import styles from "./people.module.css";
import adminStyles from "../admin/companies/admin.module.css";
import { simplifyOn } from "@/lib/ui/simplify";
import { AddPersonDrawer } from "./AddPersonDrawer";

export const metadata = { title: "People" };

// People roster — Section 8.6.

// Supabase's Email OTP Expiration is set at its max — 24h.
// Anything older than this on an unaccepted invite has a dead link.
const INVITE_LINK_EXPIRY_MS = 86400 * 1000;

// Status pill copy + tooltip. profiles.status flips to 'active' inside
// acceptInviteAction the moment the user sets a password on
// /accept-invite, so 'active' is a reliable "signed in successfully"
// signal without needing to peek at auth.users.last_sign_in_at.
// Pending rows split further: if the last invited_at is older than
// the Supabase link expiry the pill switches to a red "Expired" so
// admins know they need to Resend before the user can act on it.
function statusPill(
  status: Profile["status"],
  invitedAt: string | null
): { className: string; label: string; title: string } {
  if (status === "active") {
    return {
      className: styles.chipActive,
      label: "Active",
      title: "Active — accepted the invite",
    };
  }
  if (status === "inactive") {
    return {
      className: styles.chipInactive,
      label: "Inactive",
      title: "Inactive",
    };
  }
  // pending
  if (!invitedAt) {
    return {
      className: adminStyles.chipPending,
      label: "Pending",
      title: "Not yet invited",
    };
  }
  const ageMs = Date.now() - new Date(invitedAt).getTime();
  if (ageMs > INVITE_LINK_EXPIRY_MS) {
    return {
      className: styles.chipExpired,
      label: "Expired",
      title: `Invite link expired (sent ${formatRelativeShort(invitedAt)}). Click Resend invite to send a new one.`,
    };
  }
  return {
    className: adminStyles.chipPending,
    label: "Pending",
    title: `Invited ${formatRelativeShort(invitedAt)}`,
  };
}

function formatRelativeShort(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const diffMinutes = Math.max(0, Math.round((now - then) / 60000));
  if (diffMinutes < 1) return "just now";
  if (diffMinutes < 60) return `${diffMinutes} min ago`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  if (diffDays < 30) return `${diffDays} day${diffDays === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export default async function PeoplePage() {
  const session = await requireProfile();
  const companyId = await getEffectiveCompanyId(session);
  if (!companyId) redirect("/admin/companies");

  // The roster, the saved role descriptions and the "heads up a
  // function" check, together: none needs another's answer.
  const isAdmin = isAdminForCompany(session.profile, companyId);
  const [{ people }, savedRoles, leadsAFunction] = await Promise.all([
    getPeopleRoster(companyId),
    listRoleDescriptions(companyId),
    isAdmin ? Promise.resolve(false) : leadsAnyFunction(session.profile.id, companyId),
  ]);

  // Saved role descriptions live here rather than on a page of
  // their own: a role description is about a seat, the people are
  // on this page, and a usually-short list does not earn a twelfth
  // item in the sidebar.
  //
  // NOT gated on role_descriptions. That flag gates the surfaces
  // the agent replaced and is going off fleet-wide; gating the
  // place documents land on a flag the agent that writes them does
  // not carry is how somebody saves into a list they cannot see.
  // The card renders empty for a company that has written none,
  // which is the honest state rather than a hidden one.

  // One answer for the page: an admin or assigned guide may revise
  // any of their company's, and so may anyone who heads up a
  // function. Heading up a function is the threshold rather than a
  // claim over one row, so this no longer varies by role.
  const canRevise = isAdmin || leadsAFunction;
  // The roster controls (edit, invite, deactivate, delete) go to the
  // company's admins: its company_admin, an assigned guide, and a
  // portfolio admin a system admin switched on as its admin, who does
  // what its company_admin does (Jason, 2026-11-09). The actions ask
  // the same question (canManageProfileIn, setProfileStatusAction).
  // Ending somebody's assigned access is the company's admins' and a
  // system admin's: portfolio_assignments_delete (0205) admits its
  // company_admin, and 0348 a portfolio admin switched on as its admin.
  // Any other portfolio admin removes only its own row.
  const canRemoveAssignments =
    session.profile.role === "system_admin" ||
    session.profile.role === "company_admin" ||
    (session.profile.role === "portfolio_admin" &&
      isAdminForCompany(session.profile, companyId));
  // Inviting people into company roles is item 3 of portfolio_admin's
  // closed list (migration 0192), so the Add a person card is every
  // portfolio admin's, switched on or not.
  const canInvite = isAdmin || session.profile.role === "portfolio_admin";
  // Coach: anyone in the company, about anyone else in it, or an
  // admin for it (canCoachAbout; 0261). Self is excluded there.
  const canCoachPerson = (personId: string) =>
    canCoachAbout(session.profile, { id: personId, company_id: companyId });
  // Under the "adds-on-top" switch (simplification review, change 6)
  // the form opens from Add a person on the roster card.
  const addOnTop = simplifyOn("adds-on-top");
  const showActionsColumn = isAdmin || people.some((p) => canCoachPerson(p.id));

  return (
    <PageShell
      eyebrow="Roster"
      title="Team"
      subtitle="Everyone on the team, with how their week is going."
    >
      <section className={styles.card} aria-labelledby="roster">
        {/* Every card has a title on its navy band (Jason, 2026-11-29). */}
        <header className={styles.cardHead}>
          <h2 id="roster" className={styles.h2}>
            Your team
          </h2>
          <span className={styles.cardHeadMeta}>
            {people.length} {people.length === 1 ? "person" : "people"}
          </span>
          {canInvite && addOnTop ? <AddPersonDrawer companyId={companyId} /> : null}
        </header>
          {people.length === 0 ? (
            <p className={styles.emptyLine}>
              No one on the roster yet.{" "}
              {isAdmin ? (addOnTop ? "Add the first person with Add a person." : "Add the first person below.") : ""}
            </p>
          ) : (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Position</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th className={styles.numHead}>Open</th>
                  <th>Follow-Through Rate</th>
                  {showActionsColumn ? (
                    <th className={styles.actionHead}>Actions</th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {people.map((person) => {
                  const pill = statusPill(person.status, person.invited_at);
                  return (
                    <tr key={person.id}>
                    <td>
                      <Link
                        href={`/people/${person.id}`}
                        className={styles.personLink}
                      >
                        {person.full_name}
                      </Link>
                    </td>
                    <td className={styles.mutedCell}>
                      {person.position ?? "—"}
                    </td>
                    <td className={styles.capCell}>
                      {/* An assigned portfolio admin IS a company
                          admin here, and the cell says what they are
                          in this company rather than what they are on
                          the instance. Their platform role is not
                          this company's business, and "portfolio
                          admin" in a team list invites a question
                          nobody on that page can answer. */}
                      {/* A guide, a system admin or a portfolio admin
                          who belongs here runs this company as its admin. */}
                      {person.viaAssignment
                        ? person.assignedAsAdmin
                          ? "company admin"
                          : "team member"
                        : person.role === "aims_guide" ||
                            person.role === "system_admin" ||
                            person.role === "portfolio_admin"
                          ? "company admin"
                          : person.role.replace("_", " ")}
                    </td>
                    <td>
                      <span className={pill.className} title={pill.title}>
                        {pill.label}
                      </span>
                    </td>
                    <td className={`${styles.numCell} aims-tabular`}>
                      {person.openCount}
                    </td>
                    <td className={styles.keepRateCell}>
                      <ProgressBar
                        percent={person.keepRate}
                        label="No resolved commitments"
                      />
                    </td>
                    {showActionsColumn ? (
                      <td className={styles.actionsCell}>
                        {canCoachPerson(person.id) ? (
                          <Link
                            href={`/coach/${person.id}`}
                            className={`${styles.coachButton}`}
                          >
                            Coach
                          </Link>
                        ) : null}
                        {/* A guide's, system admin's or portfolio admin's
                            account reaches every company they work in, so
                            only a system admin manages it (0300, 0330). */}
                        {isAdmin &&
                        (!person.viaAssignment || canRemoveAssignments) &&
                        ((person.role !== "aims_guide" &&
                          person.role !== "system_admin" &&
                          person.role !== "portfolio_admin") ||
                          session.profile.role === "system_admin") ? (
                          <RowActionsMenu
                            profileId={person.id}
                            status={person.status}
                            canDelete={person.id !== session.profile.id}
                            canToggleStatus={
                              person.id !== session.profile.id &&
                              person.status !== "pending"
                            }
                            assignmentCompanyId={
                              person.viaAssignment ? companyId : undefined
                            }
                          />
                        ) : null}
                      </td>
                    ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

      {canInvite && !addOnTop ? (
        <section className={styles.card} aria-labelledby="add-person">
          <h2 id="add-person" className={styles.h2}>
            Add a person
          </h2>
          <InviteForm companyId={companyId} />
        </section>
      ) : null}

      <section className={styles.card} aria-labelledby="role-descriptions">
        <h2 id="role-descriptions" className={styles.h2}>
          Role Descriptions
        </h2>
        <RoleDescriptionsCard roles={savedRoles} canRevise={canRevise} />
      </section>
    </PageShell>
  );
}
