import {
  canOwnWorkIn,
  canWriteOwnedRow,
  isAdminForCompany,
} from "@/lib/auth/permissions";
import Link from "next/link";
import { MobileAddMenu } from "./MobileAddMenu";
import { PlanAddDrawers } from "./PlanAddDrawers";
import { PlusIcon } from "../../../components/ui/PlusIcon";
import type { requireProfile } from "@/lib/auth/current-user";
import { getCascade, type CascadePriority } from "@/lib/plan/service";
import { getPlanCommitments } from "@/lib/commitments/service";
import { loadLinkablePriorities } from "@/lib/commitments/linkable-priorities";
import { getQuartersForCompany } from "@/lib/quarters/service";
import { StatusChip } from "@/components/plan/StatusChip";
import { ProgressRing } from "@/components/plan/ProgressRing";
import { OwnerAvatar } from "@/components/plan/OwnerAvatar";
import tiles from "@/components/plan/plan-tiles.module.css";
import { QuarterSwitcher } from "./QuarterSwitcher";
import { LinkGoalToSfaSelect } from "./LinkGoalToSfaSelect";
import { SortableSfaList, SfaDragHandle } from "./SortableSfaList";
import { LinkPriorityToParentSelect } from "./LinkPriorityToParentSelect";
import { CascadePriorityRow, type ActionPlanProps } from "./CascadePriorityRow";
import { formatParentRef, NO_PARENT } from "@/lib/plan/parent-ref";
import { PlanCascadeController } from "./PlanCascadeController";
import { PlanOverview } from "./PlanOverview";
import { PlanViewSwitch, type PlanViewMode } from "./PlanViewSwitch";
import { goalAnchorId, sfaAnchorId } from "./cascade-anchor";
import { SfaAddMenu } from "./SfaAddMenu";
import { PlanAddButton, PlanDrawerBridge, PlanItemLink } from "./PlanDrawerBits";
import type { NewCommitmentContext, PlanDrawerData } from "@/components/work-drawer/context";
import styles from "./plan.module.css";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Profile } from "@/lib/types";
import { getCurrentInstanceConfig } from "@/lib/instances/current";

// Goals & Priorities' working part (Section 8.3): everything under the
// page header. /plan renders it in its PageShell and the weekly
// meeting's Strategy step renders it in the meeting, so the two are
// one surface and cannot drift apart. `q` is the quarter picked in
// the switcher; none means the open one.
//
// A focus area, goal or priority opens in the work drawer, over the
// plan, and so does every Add (Jason, 2026-12-05). `open` is the item
// a link asked for (/plan?open=priority:<id>, where the old detail
// pages redirect): with no quarter picked, a priority's own quarter is
// shown, so the priority is on the page to open.

type Session = Awaited<ReturnType<typeof requireProfile>>;

// What is still to do under a priority, not how much has ever been
// attached to it.
//
// This read "N commitments" and counted kept + open + missed, so a
// finished priority said "3 commitments" forever and a live one gave
// no sense of what was outstanding. The progress bar beside it
// already says how much is done; the meta line is the better place
// for what is left.
//
// The word "open" is load-bearing. "1 commitment" beside a bar
// reading 50% looks like one of the two numbers is wrong, and only
// the label tells you they are answering different questions.

export async function PlanView({
  session,
  companyId,
  q,
  open,
  view = "details",
}: {
  session: Session;
  companyId: string;
  q: string | undefined;
  open?: string;
  // Details (the cascade, every row) or Overview (the plan as one
  // tree, PlanOverview). From ?view=overview.
  view?: PlanViewMode;
}) {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const quarters = await getQuartersForCompany(companyId);
  const openQuarter = quarters.find((quarter) => quarter.status === "open");
  const linkedQuarterId = q ? null : await quarterOfLinkedPriority(supabase, companyId, open);
  const selectedQuarter =
    (q && quarters.find((quarter) => quarter.id === q)) ||
    (linkedQuarterId && quarters.find((quarter) => quarter.id === linkedQuarterId)) ||
    openQuarter ||
    quarters[0] ||
    null;

  // The cascade and the company's people, together: the second needs
  // only the company.
  const [cascade, { data: people }] = await Promise.all([
    getCascade(companyId, selectedQuarter ? selectedQuarter.id : null),
    supabase
      .from("profiles")
      .select("id, full_name")
      .eq("company_id", companyId)
      .order("full_name"),
  ]);
  const roster = (people ?? []) as Pick<Profile, "id" | "full_name">[];

  // Every priority on the page, wherever it renders, and every
  // commitment under them: the action plans, and each priority's
  // drawer.
  const allPriorities: CascadePriority[] = [
    ...cascade.sfas.flatMap((sfa) => [...sfa.goals.flatMap((g) => g.priorities), ...sfa.priorities]),
    ...cascade.orphanGoals.flatMap((g) => g.priorities),
    ...cascade.orphanPriorities,
  ];
  const planCommitments = await getPlanCommitments(companyId, allPriorities);

  // A company's admins: its company_admin, an assigned guide, a
  // portfolio admin a system admin switched on as its admin.
  const isAdmin = isAdminForCompany(session.profile, companyId);

  // What a commitment can be linked to: the OPEN quarter's open
  // priorities, grouped by what each sits under and A to Z inside a
  // group (linkable-priorities.ts), whichever quarter is on screen. A
  // closed quarter refuses new links, and a finished priority is not
  // somewhere new work goes, so neither offers an Add either.
  const linkable = openQuarter ? await loadLinkablePriorities(supabase, companyId, openQuarter.id) : [];
  const linkableIds = new Set(linkable.map((p) => p.id));

  const sfaOptions = cascade.sfas.map((sfa) => ({ id: sfa.id, title: sfa.title }));
  const goalOptions = [
    ...cascade.sfas.flatMap((sfa) =>
      sfa.goals.map((g) => ({ id: g.id, title: g.title }))
    ),
    ...cascade.orphanGoals.map((g) => ({ id: g.id, title: g.title })),
  ];

  // What the drawer needs to show any item on the page (context.ts).
  const canAddCommitment = canOwnWorkIn(session.profile, companyId);
  const writable = Object.values(planCommitments.byPriority)
    .flat()
    .filter((c) => canWriteOwnedRow(session.profile, c))
    .map((c) => c.id);
  const plan: PlanDrawerData = {
    companyId,
    cascade,
    commitments: planCommitments.byPriority,
    writable,
    roster: planCommitments.roster,
    planPeople: roster,
    quarters: quarters.map((quarter) => ({ id: quarter.id, label: quarter.label, status: quarter.status })),
    quarterId: selectedQuarter?.id ?? null,
    isAdmin,
    currentUserId: session.profile.id,
    canAddCommitment,
    linkablePriorityIds: [...linkableIds],
    todayIso: planCommitments.todayIso,
    thisFriday: planCommitments.thisFriday,
  };
  const newCommitment = (priorityId: string | null): NewCommitmentContext => ({
    roster: planCommitments.roster,
    priorityOptions: priorityId ? [] : linkable,
    functionalAreaOptions: [],
    thisFriday: planCommitments.thisFriday,
    currentUserId: session.profile.id,
    isAdmin,
    fixedPriorityId: priorityId,
  });
  const rowsCtx: ActionPlanProps["rows"] = {
    writable,
    roster: planCommitments.roster,
    todayIso: planCommitments.todayIso,
    currentUserId: session.profile.id,
    isAdmin,
    thisFriday: planCommitments.thisFriday,
  };
  const actionPlanFor = (priorityId: string): ActionPlanProps => ({
    commitments: planCommitments.byPriority[priorityId] ?? [],
    rows: rowsCtx,
    addCtx: canAddCommitment && linkableIds.has(priorityId) ? newCommitment(priorityId) : null,
  });

  return (
    <>
      <PlanDrawerBridge plan={plan} />
      {/* The bar under the header (2026-11-23): the quarter, Details |
          Overview (2026-12-06, where Expand all and Collapse all
          were), and Add. It is always there: focus
          areas and goals aren't quarter-scoped, so the top of the
          cascade can be filled in before a quarter is open. Only
          priorities need one, and the priority form gates that. */}
      <PlanCascadeController
        toolbarMiddle={<PlanViewSwitch view={view} />}
        toolbarStart={
          quarters.length > 0 ? (
          <QuarterSwitcher
            quarters={quarters.map((quarter) => ({
              id: quarter.id,
              label: quarter.label,
              status: quarter.status,
            }))}
            selectedId={selectedQuarter?.id ?? null}
          />
        ) : (
          <span className={styles.toolbarMuted}>
            No quarters yet. Open one to add priorities.
          </span>
        )
        }
        toolbarEnd={
          isAdmin ? (
          <MobileAddMenu>
            {!openQuarter ? (
              <Link href="/quarters" className={styles.toolbarGhost}>
                + {quarters.length === 0 ? "Open your first quarter" : "Open next quarter"}
              </Link>
            ) : null}
            {/* The four adds. Each opens the work drawer, where the
                plan's items open too. See PlanAddDrawers. */}
            <PlanAddDrawers
              canAddPriority={selectedQuarter !== null}
              commitmentCtx={
                canAddCommitment && linkable.length > 0 ? newCommitment(null) : null
              }
            />
          </MobileAddMenu>
        ) : null
        }
      >
          {view === "overview" ? (
            <PlanOverview
              cascade={cascade}
              commitments={planCommitments.byPriority}
              quarterLabel={selectedQuarter?.label ?? null}
              todayIso={planCommitments.todayIso}
            />
          ) : (
          <div className={styles.cascade}>
            {cascade.sfas.length === 0 && cascade.orphanGoals.length === 0 &&
              cascade.orphanPriorities.length === 0 ? (
              <EmptyCascade isAdmin={isAdmin} />
            ) : null}

            {/* The order is the company's, so only its admins get the
                drag handles; everyone else gets the same cards, still. */}
            <SortableSfaList
              canReorder={isAdmin}
              items={cascade.sfas.map((sfa) => ({
                id: sfa.id,
                card: (
              <details
                id={sfaAnchorId(sfa.id)}
                className={styles.sfaCard}
                data-sfa-id={sfa.id}
                open
              >
                <summary className={styles.sfaSummary}>
                  <SfaDragHandle title={sfa.title} />
                  <div className={styles.summaryMain}>
                    <span className={styles.levelLabel}>
                      Focus Area
                    </span>
                    <PlanItemLink kind="sfa" id={sfa.id} className={styles.sfaTitle}>
                      {sfa.title}
                    </PlanItemLink>
                    <span className={styles.sponsorLabel}>
                      Sponsor: {sfa.sponsor?.full_name ?? "No sponsor yet"}
                    </span>
                  </div>
                  <div className={styles.summaryEnd}>
                    <StatusChip status={sfa.status} />
                    {/* The band's number, big and chartreuse, as on
                        the Scoreboard's navy panels. */}
                    <span className={sfa.percent === null ? styles.bandPercentNone : styles.bandPercent}>
                      {sfa.percent === null ? "No progress yet" : `${Math.round(sfa.percent)}%`}
                    </span>
                    {isAdmin ? (
                      <SfaAddMenu
                        sfaId={sfa.id}
                        sfaTitle={sfa.title}
                        canAddPriority={selectedQuarter !== null}
                      />
                    ) : null}
                  </div>
                </summary>

                <div className={styles.sfaBody}>
                  {/* Goals and direct priorities are PEERS here: one
                      list, same indent, each row named by its own
                      level eyebrow. `sfa_progress` averages them
                      one-each, so rendering a priority as a lesser
                      kind of child would contradict the number in
                      the summary above. */}
                  {sfa.goals.length === 0 && sfa.priorities.length === 0 ? (
                    <p className={styles.emptyLine}>
                      Nothing under this focus area yet.
                    </p>
                  ) : (
                    <ul className={styles.rowList}>
                      {sfa.goals.map((goal) => (
                        <li key={goal.id} className={styles.goalItem}>
                          <details
                            id={goalAnchorId(goal.id)}
                            className={styles.goalDetails}
                            data-goal-id={goal.id}
                            open
                          >
                            <summary className={styles.goalSummary}>
                              <ProgressRing id={goal.id} percent={goal.percent} label="No priorities yet" />
                              <div className={styles.summaryMain}>
                                <span className={styles.levelLabel}>
                                  Goal
                                </span>
                                <PlanItemLink kind="goal" id={goal.id} className={styles.goalTitle}>
                                  {goal.title}
                                </PlanItemLink>
                                <span className={`${styles.rowMeta} ${tiles.person}`}>
                                  <OwnerAvatar name={goal.owner?.full_name} size="xs" />
                                  {goal.owner?.full_name ?? "Unassigned"}
                                  {goal.target_date
                                    ? ` · Target ${goal.target_date}`
                                    : ""}
                                </span>
                              </div>
                              <div className={styles.summaryEnd}>
                                <StatusChip status={goal.status} />
                              </div>
                            </summary>
                            <div className={styles.goalBody}>
                              {goal.priorities.length === 0 ? (
                                <p className={styles.emptyLine}>
                                  {selectedQuarter
                                    ? `No priorities for ${selectedQuarter.label} yet.`
                                    : "No priorities yet."}
                                </p>
                              ) : (
                                <ul className={styles.rowList}>
                                  {goal.priorities.map((priority) => (
                                    <CascadePriorityRow
                                      key={priority.id}
                                      priority={priority}
                                      actionPlan={actionPlanFor(priority.id)}
                                    />
                                  ))}
                                </ul>
                              )}

                              {isAdmin && selectedQuarter ? (
                                <PlanAddButton
                                  add={{
                                    plan: {
                                      what: "priority",
                                      parent: formatParentRef({ kind: "goal", id: goal.id }),
                                    },
                                  }}
                                  className={styles.addSummaryNested}
                                  testId="goal-add-priority"
                                >
                                  <PlusIcon />Add quarterly priority
                                </PlanAddButton>
                              ) : null}
                            </div>
                          </details>
                        </li>
                      ))}
                      {/* Where the goals end and the focus area's own
                          priorities begin (Jason, 2026-12-06): without
                          it, a priority with no goal read as if it
                          belonged to the goal just above it. Still
                          peers in the list, as the comment above
                          requires: a label, not a lesser indent. */}
                      {sfa.priorities.length > 0 ? (
                        <li className={styles.directDivider} data-testid="plan-direct-divider">
                          <svg
                            aria-hidden="true"
                            className={styles.directDividerIcon}
                            width="22"
                            height="22"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                          >
                            <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
                          </svg>
                          <span className={styles.directDividerText}>
                            <span className={styles.directDividerLabel}>
                              {sfa.goals.length > 0
                                ? "Priorities not under a goal"
                                : "Priorities in this focus area"}
                              {` · ${sfa.priorities.length}`}
                            </span>
                            <span className={styles.directDividerNote}>
                              {sfa.goals.length > 0
                                ? `These count toward ${sfa.title} directly, alongside its goals.`
                                : `These count toward ${sfa.title} directly.`}
                            </span>
                          </span>
                        </li>
                      ) : null}
                      {sfa.priorities.map((priority) => (
                        <CascadePriorityRow
                          key={priority.id}
                          priority={priority}
                          actionPlan={actionPlanFor(priority.id)}
                        />
                      ))}
                    </ul>
                  )}

                </div>
              </details>
                ),
              }))}
            />

            {/* Orphan goals — never hidden per Section 8.3 */}
            {cascade.orphanGoals.length > 0 ? (
              <section className={styles.orphanCard} aria-labelledby="orphan-goals">
                <header className={styles.orphanHeader}>
                  <h2 id="orphan-goals" className={styles.orphanTitle}>
                    Goals without a focus area
                  </h2>
                  <p className={styles.orphanNote}>
                    These are ready to be linked whenever you decide where they belong.
                  </p>
                </header>
                <ul className={styles.rowList}>
                  {cascade.orphanGoals.map((goal) => (
                    <li
                      key={goal.id}
                      id={goalAnchorId(goal.id)}
                      className={styles.goalItem}
                    >
                      <ProgressRing id={goal.id} percent={goal.percent} label="No priorities yet" />
                      <div className={styles.summaryMain}>
                        <span className={styles.levelLabel}>
                          Goal
                        </span>
                        <PlanItemLink kind="goal" id={goal.id} className={styles.goalTitle}>
                          {goal.title}
                        </PlanItemLink>
                        <span className={`${styles.rowMeta} ${tiles.person}`}>
                          <OwnerAvatar name={goal.owner?.full_name} size="xs" />
                          {goal.owner?.full_name ?? "Unassigned"}
                          {goal.target_date ? ` · Target ${goal.target_date}` : ""}
                        </span>
                      </div>
                      <div className={styles.summaryEnd}>
                        <StatusChip status={goal.status} />
                        {isAdmin ? (
                          <LinkGoalToSfaSelect
                            goalId={goal.id}
                            currentSfaId={null}
                            options={sfaOptions}
                          />
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {/* Orphan priorities — same treatment */}
            {cascade.orphanPriorities.length > 0 ? (
              <section
                className={styles.orphanCard}
                aria-labelledby="orphan-priorities"
              >
                <header className={styles.orphanHeader}>
                  <h2 id="orphan-priorities" className={styles.orphanTitle}>
                    Standalone Quarterly Priorities
                  </h2>
                  <p className={styles.orphanNote}>
                    Priorities that aren&rsquo;t tied to a goal or a focus area yet. Link one when the plan takes shape.
                  </p>
                </header>
                <ul className={styles.rowList}>
                  {cascade.orphanPriorities.map((priority) => (
                    <CascadePriorityRow
                      key={priority.id}
                      priority={priority}
                      actionPlan={actionPlanFor(priority.id)}
                      explainOrphan
                      trailing={
                        isAdmin ? (
                          <LinkPriorityToParentSelect
                            priorityId={priority.id}
                            currentParent={NO_PARENT}
                            goalOptions={goalOptions}
                            sfaOptions={sfaOptions}
                          />
                        ) : null
                      }
                    />
                  ))}
                </ul>
              </section>
            ) : null}

          </div>
          )}
          </PlanCascadeController>

    </>
  );
}

function EmptyCascade({ isAdmin }: { isAdmin: boolean }) {
  return (
    <section className={styles.emptyCard}>
      <p className={styles.emptyLead}>
        This plan is a blank canvas.
      </p>
      <p className={styles.emptyLine}>
        {isAdmin
          ? "Start with a focus area or drop a goal in directly — you can link it up later."
          : "Your team's plan for this quarter will appear here once it's set up."}
      </p>
    </section>
  );
}

// The quarter of the priority a link names (?open=priority:<id>), so
// the plan shows the quarter it is in. Only a priority of this company:
// anything else shows the plan as it would be without the link.
async function quarterOfLinkedPriority(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  companyId: string,
  open: string | undefined
): Promise<string | null> {
  const m = open ? /^priority:([0-9a-f-]{36})$/i.exec(open) : null;
  if (!m) return null;
  const { data } = await supabase
    .from("priorities")
    .select("quarter_id, company_id")
    .eq("id", m[1])
    .maybeSingle<{ quarter_id: string; company_id: string }>();
  return data && data.company_id === companyId ? data.quarter_id : null;
}
