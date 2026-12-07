import { StatusChip } from "@/components/plan/StatusChip";
import { OwnerAvatar } from "@/components/plan/OwnerAvatar";
import tiles from "@/components/plan/plan-tiles.module.css";
import { keptTooltip } from "@/components/plan/ProgressBar";
import { COMMITMENTS_KEPT } from "@/lib/facts/plan-progress";
import type { CascadePriority } from "@/lib/plan/service";
import type { CommitmentWithMeta } from "@/lib/commitments/service";
import { orphanReason, orphanReasonLabel } from "@/lib/plan/orphan-reason";
import type { NewCommitmentContext, PlanDrawerData } from "@/components/work-drawer/context";
import { PlanCommitmentRow } from "@/components/work-drawer/PlanPanels";
import commitmentStyles from "../commitments/commitments.module.css";
import { PlanAddButton, PlanItemLink } from "./PlanDrawerBits";
import styles from "./plan.module.css";

// One quarterly priority row in the /plan cascade.
//
// Extracted because there are THREE places a priority renders on this
// page: under a goal, under a focus area directly (migration 0209), and
// in the standalone section at the bottom. Three copies of the same
// markup is how the owner line and the open-commitment count drift
// apart on two of them.
//
// `trailing` is for controls that belong to one context only — the
// link picker on a standalone row, which the other two don't have.
//
// `explainOrphan` is only ever true in the standalone section, and
// only says something when the row GOT there rather than started
// there. Under a goal or a focus area the parent is right above it
// and the question does not arise.
//
// THE ACTION PLAN (Jason, 2026-12-05). Under the row, "3 open
// commitments" opens the priority's open commitments, the same rows as
// the Commitments page, with an Add at the foot. Open on arrival
// whenever something is open (Jason, 2026-12-06: the page opens fully
// expanded and Expand all is gone); with nothing open it stays one
// line. What was done lives in the priority's drawer.
//
// THE NAVY TILE (Jason, 2026-12-05). The row is a small split tile:
// the percent in chartreuse on a navy panel, with its status, beside
// the title, owner and action plan. The open commitments sit under
// Late, This week and Later. Stacks on a phone.

export type ActionPlanProps = {
  commitments: CommitmentWithMeta[];
  rows: Pick<PlanDrawerData, "writable" | "roster" | "todayIso" | "thisFriday" | "currentUserId" | "isAdmin">;
  // null when this person cannot add a commitment to this priority
  // (no right to, or the priority is complete or in a closed quarter).
  addCtx: NewCommitmentContext | null;
};

// The open commitments in the order a team reads them: what is late,
// what is due this week, what comes after. A group with nothing in it
// says nothing.
export function groupOpenCommitments(
  open: CommitmentWithMeta[],
  todayIso: string,
  thisFriday: string
): Array<{ key: "late" | "week" | "later"; label: string; rows: CommitmentWithMeta[] }> {
  const late = open.filter((c) => c.due_date < todayIso);
  const week = open.filter((c) => c.due_date >= todayIso && c.due_date <= thisFriday);
  const later = open.filter((c) => c.due_date > thisFriday);
  return [
    { key: "late" as const, label: "Late", rows: late },
    { key: "week" as const, label: "This week", rows: week },
    { key: "later" as const, label: "Later", rows: later },
  ].filter((g) => g.rows.length > 0);
}

export function CascadePriorityRow({
  priority,
  actionPlan,
  trailing,
  explainOrphan = false,
}: {
  priority: CascadePriority;
  actionPlan: ActionPlanProps;
  trailing?: React.ReactNode;
  explainOrphan?: boolean;
}) {
  const orphanLabel = explainOrphan
    ? orphanReasonLabel(orphanReason(priority))
    : null;
  const open = actionPlan.commitments.filter((c) => c.status === "open");
  const groups = groupOpenCommitments(open, actionPlan.rows.todayIso, actionPlan.rows.thisFriday);
  const owner = priority.owner?.full_name ?? null;
  return (
    <li className={tiles.tile} data-testid="plan-priority-row">
      {/* The navy panel: how far along it is, in chartreuse, and its
          status. The Scoreboard's split tile, small. */}
      <div className={tiles.side} title={priority.percent === null ? undefined : keptTooltip("priority")}>
        <span className={`${tiles.percent} ${priority.percent === null ? tiles.percentNone : ""}`}>
          {priority.percent === null ? "—" : `${Math.round(priority.percent)}%`}
        </span>
        <span className={tiles.done}>{priority.percent === null ? "No commitments yet" : COMMITMENTS_KEPT.label}</span>
        <StatusChip status={priority.status} />
      </div>

      <div className={tiles.body}>
        <div className={tiles.bodyTop}>
          <div className={tiles.bodyMain}>
            {/* Wrapped, because .bodyMain is a flex COLUMN — two
                pills dropped straight into it stack, which reads as two
                unrelated labels rather than one qualifying the other. */}
            <span className={styles.rowLabels}>
              <span className={styles.levelLabel}>Quarterly Priority</span>
              {orphanLabel ? (
                <span className={styles.orphanReasonChip}>{orphanLabel}</span>
              ) : null}
            </span>
            <PlanItemLink kind="priority" id={priority.id} className={styles.priorityTitle}>
              {priority.title}
            </PlanItemLink>
            <span className={`${styles.rowMeta} ${tiles.person}`}>
              <OwnerAvatar name={owner} size="xs" />
              {owner ?? "Unassigned"}
              {priority.due_date ? ` · Due ${priority.due_date}` : ""}
            </span>
          </div>
          {trailing}
        </div>

        <details className={styles.actionPlan} data-priority-id={priority.id} open={open.length > 0}>
          <summary className={styles.actionPlanSummary}>
            {openCommitmentsLabel(open.length)}
          </summary>
          <div className={styles.actionPlanBody}>
            {open.length === 0 ? (
              <p className={styles.emptyLine}>Nothing open on this priority.</p>
            ) : (
              groups.map((g) => (
                <div key={g.key}>
                  <p
                    className={`${tiles.groupHead} ${
                      g.key === "late" ? tiles.groupLate : g.key === "week" ? tiles.groupThisWeek : ""
                    }`}
                  >
                    {g.label}
                  </p>
                  <ul className={commitmentStyles.rowList}>
                    {g.rows.map((c) => (
                      <PlanCommitmentRow key={c.id} c={c} plan={actionPlan.rows} />
                    ))}
                  </ul>
                </div>
              ))
            )}
            {actionPlan.addCtx ? (
              <PlanAddButton
                add={{ commitment: actionPlan.addCtx }}
                className={styles.addSummaryNested}
                testId="priority-add-commitment"
              >
                + Add a commitment
              </PlanAddButton>
            ) : null}
          </div>
        </details>
      </div>
    </li>
  );
}

// Counts what is LEFT to do, not what has been done — the number in
// the navy panel already says how much is done, which is why a
// priority can read "1 open commitment" and 50% at the same time.
export function openCommitmentsLabel(openCount: number): string {
  if (openCount === 0) return "No open commitments";
  return `${openCount} open commitment${openCount === 1 ? "" : "s"}`;
}
