import { StatusChip } from "@/components/plan/StatusChip";
import { ProgressBar } from "@/components/plan/ProgressBar";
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
// the Commitments page, with an Add at the foot. Closed by default, so
// a plan of fifteen priorities is still fifteen rows; Expand all opens
// every one. What was done lives in the priority's drawer.

export type ActionPlanProps = {
  commitments: CommitmentWithMeta[];
  rows: Pick<PlanDrawerData, "writable" | "roster" | "todayIso" | "currentUserId" | "isAdmin">;
  // null when this person cannot add a commitment in this company.
  addCtx: NewCommitmentContext | null;
};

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
  return (
    <li className={styles.priorityItem} data-testid="plan-priority-row">
      <div className={styles.summaryMain}>
        {/* Wrapped, because .summaryMain is a flex COLUMN — two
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
        <span className={styles.rowMeta}>
          {priority.owner?.full_name ?? "Unassigned"}
          {priority.due_date ? ` · Due ${priority.due_date}` : ""}
        </span>
      </div>
      <div className={styles.summaryEnd}>
        <StatusChip status={priority.status} />
        <ProgressBar percent={priority.percent} label="No commitments yet" />
        {trailing}
      </div>

      <details className={styles.actionPlan} data-priority-id={priority.id}>
        <summary className={styles.actionPlanSummary}>
          {openCommitmentsLabel(open.length)}
        </summary>
        <div className={styles.actionPlanBody}>
          {open.length === 0 ? (
            <p className={styles.emptyLine}>Nothing open on this priority.</p>
          ) : (
            <ul className={commitmentStyles.rowList}>
              {open.map((c) => (
                <PlanCommitmentRow key={c.id} c={c} plan={actionPlan.rows} />
              ))}
            </ul>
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
    </li>
  );
}

// Counts what is LEFT to do, not what has been done — the bar beside
// it already says how much is done, which is why a priority can read
// "1 open commitment" and 50% at the same time.
export function openCommitmentsLabel(openCount: number): string {
  if (openCount === 0) return "No open commitments";
  return `${openCount} open commitment${openCount === 1 ? "" : "s"}`;
}
