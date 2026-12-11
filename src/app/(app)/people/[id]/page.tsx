import Link from "next/link";
import { SplitTile, SplitTileStat } from "@/components/ui/SplitTile";
import { isCompanyRole } from "@/lib/types";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { canCoachAbout, isAdminForCompany } from "@/lib/auth/permissions";
import { getPersonScorecard } from "@/lib/people/service";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { KeepRateBarChart } from "@/components/charts/KeepRateBarChart";
import { CommitmentResolutionChip } from "@/components/plan/CommitmentResolutionChip";
import { PrivacyNote } from "@/components/ui/PrivacyNote";
import { formatShortDate, formatWeekBeginning } from "@/lib/dates";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getUserStrengths } from "@/lib/strengths/user-strengths";
import { EditUserForm } from "./edit/EditUserForm";
import { StrengthsEditor } from "@/components/strengths/StrengthsEditor";
import { TermTooltip } from "@/components/ui/TermTooltip";
import type { Profile } from "@/lib/types";
import styles from "../people.module.css";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { planItemHref } from "@/lib/plan/item-href";
import { companyMembers } from "@/lib/people/members";

export const metadata = { title: "Scorecard" };

// Person Scorecard — Section 8.6.

type PageProps = { params: Promise<{ id: string }> };

export default async function PersonScorecardPage({ params }: PageProps) {
  const session = await requireProfile();
  const { id } = await params;

  // The company being viewed scores someone with no company of their
  // own: a portfolio admin on its Team list (0348, 0349).
  const data = await getPersonScorecard(id, await getEffectiveCompanyId(session));
  if (!data) notFound();

  const isSelf = session.profile.id === id;
  // The person's company's admins: its company_admin, an assigned
  // guide, a portfolio admin switched on as its admin (Jason,
  // 2026-11-09). updateUserAction and saveUserStrengthsAction ask the
  // same.
  const isAdmin =
    session.profile.role === "system_admin" ||
    isAdminForCompany(session.profile, data.company.id);
  // Coach: anyone in the company, or an admin for it (canCoachAbout;
  // 0261). Never on your own page.
  const canCoach = canCoachAbout(session.profile, { id, company_id: data.profile.company_id });

  // Everyone sees Details + Strengths at the top of the page.
  // Admins get editable inputs + a Save button; team members and
  // managers see the same fields in read-only mode. Self-serve
  // basic edits still route through /profile for non-admins.
  const editorBundle = await loadEditorBundle(id, { company_id: data.company.id });
  // A guide who belongs to this company (their own coaching business)
  // is edited by a system admin only: their account reaches every
  // client they coach. updateUserAction and 0300 say the same.
  const subjectIsMember = isCompanyRole(data.profile.role);
  const canEditPerson =
    session.profile.role === "system_admin" || (isAdmin && subjectIsMember);

  return (
    <div className={styles.stage}>
      <section className={styles.hero} aria-label="Person summary">
        <div className={styles.heroInner}>
          <Link href="/people" className={styles.heroCrumb}>
            ← Back to people
          </Link>
          <h1 className={styles.h1}>{data.profile.full_name}</h1>
          <span className={styles.rule} aria-hidden="true" />
          <p className={styles.subtitle}>
            {data.profile.position ?? "Team member"} · {data.company.name}
          </p>
        </div>
      </section>

      {/* Actions under the header, not on it (nothing in the hero;
          Jason, 2026-11-23), as the app's standard buttons. */}
      <div className={styles.heroActions}>
        {isSelf ? (
          <Link href="/profile" className={styles.heroAction}>
            Edit my profile
          </Link>
        ) : null}
        {isSelf ? (
          <Link href="/ask-aimee" className={styles.heroCoachAction}>
            Ask Aimee
          </Link>
        ) : null}
        {canCoach ? (
          <Link
            href={`/coach/${id}`}
            className={styles.heroCoachAction}
          >
            Coach {data.profile.full_name.split(" ")[0]}
          </Link>
        ) : null}
        {isSelf ? (
          <Link
            href={`/people/${id}/strengths`}
            className={styles.heroAction}
          >
            Edit my strengths
          </Link>
        ) : null}
      </div>

      <div className={styles.content}>
        {editorBundle ? (
          <>
            {/* ---- Details (editable for admins, read-only otherwise) ---- */}
            <section className={styles.card} aria-labelledby="details">
              <h2 id="details" className={styles.h2}>
                Details
              </h2>
              <p className={styles.cardMeta}>
                Name, email, position, role, and who they report to.
              </p>
              <EditUserForm
                subject={data.profile}
                initialEmail={editorBundle.email}
                roster={editorBundle.roster}
                callerRole={session.profile.role}
                readOnly={!canEditPerson}
              />
            </section>

            {/* ---- Strengths (editable for admins, read-only otherwise) ---- */}
            <section className={styles.card} aria-labelledby="strengths">
              <h2 id="strengths" className={styles.h2}>
                Strengths
              </h2>
              <p className={styles.cardMeta}>
                What this person is great at (Strengths) and what
                energises them most (Superpowers). Both feed the
                coaching prompt.
              </p>
              <StrengthsEditor
                userId={data.profile.id}
                initial={editorBundle.strengths}
                heading=""
                readOnly={!canEditPerson}
              />
            </section>
          </>
        ) : null}

        {/* ---- Scorecard ---- */}
        {/* The Scoreboard split tile (2026-11-21): the rate in the navy
            panel, the counts and the trend beside it. */}
        <SplitTile
          id="scorecard"
          title="Scorecard"
          meta="Open quarter."
          aside={
            <SplitTileStat
              value={data.stats.keepRate === null ? null : `${data.stats.keepRate}%`}
              label="Follow-Through Rate"
              empty="Nothing resolved yet"
            />
          }
        >
          <div className={styles.personStatRow}>
            <PersonStat
              label="Kept"
              term="kept"
              value={String(data.stats.keptOnTimeCount)}
            />
            <PersonStat
              label="Kept late"
              value={String(data.stats.keptLateCount)}
            />
            <PersonStat
              label="Missed"
              term="missed"
              value={String(data.stats.missedCount)}
            />
            <PersonStat
              label="Overdue"
              value={String(data.stats.overdueCount)}
            />
          </div>

          <div className={styles.trendWrap}>
            <p className={styles.cardMeta}>Last 12 weeks</p>
            <KeepRateBarChart
              bars={data.keepRateTrend}
              ariaLabel={`Follow-through rate by week for ${data.profile.full_name}`}
            />
          </div>

          <div style={{ marginTop: "var(--space-4)", display: "flex" }}>
            {isSelf ? (
              <PrivacyNote tone="private">
                Your follow-through numbers here are visible to everyone at
                your company. Conversations with Aimee are different: only the
                person who started a conversation can see it, so a
                conversation someone has about you is theirs alone, and you
                never see it. AiMS reviews anonymised summaries of
                conversation themes to improve Aimee.
              </PrivacyNote>
            ) : (
              <PrivacyNote tone="managerial">
                This scorecard is visible to everyone at the company,{" "}
                {data.profile.full_name.split(" ")[0]} included.
              </PrivacyNote>
            )}
          </div>
        </SplitTile>

        {/* ---- Open Commitments ---- */}
        <section className={styles.card} aria-labelledby="open">
          <h2 id="open" className={styles.h2}>
            Open commitments
          </h2>
          {data.openCommitments.length === 0 ? (
            <p className={styles.emptyLine}>
              No open commitments right now.
            </p>
          ) : (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Action</th>
                  <th>Due</th>
                  <th>Week</th>
                  <th>Flag</th>
                </tr>
              </thead>
              <tbody>
                {data.openCommitments.map((commitment) => {
                  const isPastDue = commitment.due_date < data.todayIso;
                  return (
                    <tr key={commitment.id}>
                      <td>
                        {commitment.description}
                      </td>
                      <td className={styles.mutedCell}>
                        {commitment.priority ? (
                          <Link
                            href={planItemHref("priority", commitment.priority.id)}
                            className={styles.personLink}
                          >
                            {commitment.priority.title}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={`${styles.mutedCell} aims-tabular`}>
                        {formatShortDate(commitment.due_date)}
                      </td>
                      <td className={`${styles.mutedCell} aims-tabular`}>
                        {formatShortDate(commitment.week_ending)}
                      </td>
                      <td>
                        {isPastDue ? (
                          <span className={styles.chipPastDue}>Past due</span>
                        ) : (
                          ""
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        {/* ---- History ---- */}
        <section className={styles.card} aria-labelledby="history">
          <h2 id="history" className={styles.h2}>
            History
          </h2>
          {data.history.length === 0 ? (
            <p className={styles.emptyLine}>
              Nothing resolved yet.
            </p>
          ) : (
            data.history.map((group) => (
              <div key={group.weekEnding} className={styles.historyGroup}>
                <div className={styles.weekLabel}>
                  Week beginning {formatWeekBeginning(group.weekEnding)}
                </div>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Description</th>
                      <th>Action</th>
                      <th>Due</th>
                      <th>Resolution</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.commitments.map((commitment) => (
                      <tr key={commitment.id}>
                        <td>
                          {commitment.description}
                          {commitment.missed_reason ? (
                            <p className={styles.reasonNote}>
                              Reason: {commitment.missed_reason}
                            </p>
                          ) : null}
                        </td>
                        <td className={styles.mutedCell}>
                          {commitment.priority ? (
                            <Link
                              href={planItemHref("priority", commitment.priority.id)}
                              className={styles.personLink}
                            >
                              {commitment.priority.title}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className={`${styles.mutedCell} aims-tabular`}>
                          {formatShortDate(commitment.due_date)}
                        </td>
                        <td>
                          <CommitmentResolutionChip commitment={commitment} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}

function PersonStat({
  label,
  value,
  term,
}: {
  label: string;
  value: string;
  // Optional glossary term. When provided, the label wraps in a
  // TermTooltip so the scorecard teaches vocabulary on hover /
  // focus — Kept, Missed, Follow-Through Rate all read as
  // dotted-underlined links to their definition.
  term?: import("@/lib/terminology").TermKey;
}) {
  return (
    <div className={styles.personStat}>
      <span className={`${styles.personStatValue} aims-tabular`}>{value}</span>
      <span className={styles.personStatLabel}>
        {term ? <TermTooltip term={term}>{label}</TermTooltip> : label}
      </span>
    </div>
  );
}

// Loads everything the inline Details + Strengths sections need: the
// person's sign-in email (through profile_email, which lets the
// company's people, its guides and system admins see it; 0253), the
// company roster for the reports-to picker, and the person's current
// strengths list.
async function loadEditorBundle(
  subjectId: string,
  profile: { company_id: string | null }
): Promise<{
  email: string;
  roster: Array<Pick<Profile, "id" | "full_name">>;
  strengths: Awaited<ReturnType<typeof getUserStrengths>>;
} | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const [{ data: email }, strengths, rosterRes] = await Promise.all([
    supabase.rpc("profile_email", { p_profile_id: subjectId }),
    getUserStrengths(subjectId),
    profile.company_id
      ? companyMembers(supabase, profile.company_id)
          .select("id, full_name")
          .neq("id", subjectId)
          .neq("status", "inactive")
          .order("full_name")
      : Promise.resolve({ data: [] as Array<Pick<Profile, "id" | "full_name">> }),
  ]);

  return {
    email: typeof email === "string" ? email : "",
    roster: (rosterRes.data ?? []) as Array<Pick<Profile, "id" | "full_name">>,
    strengths,
  };
}
