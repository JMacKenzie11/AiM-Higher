import type { Cascade, CascadeGoal, CascadePriority } from "@/lib/plan/service";
import type { CommitmentWithMeta } from "@/lib/commitments/service";
import { formatShortDate } from "@/lib/dates";
import { byDueDate } from "@/lib/plan/overview-order";
import { PanZoomTree } from "../chart/PanZoomTree";
import { PlanItemLink } from "./PlanDrawerBits";
import styles from "./plan-overview.module.css";

// The plan on one canvas (Overview, beside Details): focus areas across
// the top, each one's goals spread beneath it, and under every goal its
// priorities with their commitments. The same pan, zoom, fit and full
// screen as the functional chart, because the shape is the same: a
// tree one row wide at the top that grows down.
//
// Read-only on purpose. A focus area, goal or priority opens in the
// work drawer, as it does in Details; everything else is done there.

// ORDER (Jason, 2026-12-06). Focus areas, goals and priorities in the
// order Details shows them (the cascade's own), so switching views
// never rearranges anything. Commitments run down each priority by due
// date, kept and open together: the spine reads as a timeline, kept at
// the top, then what is late, then what is still to come.

type Props = {
  cascade: Cascade;
  commitments: Record<string, CommitmentWithMeta[]>;
  // The quarter on show, for "No Q4 2026 priorities"; null when the
  // company has no quarter yet.
  quarterLabel: string | null;
  todayIso: string;
};

type Ctx = Pick<Props, "commitments" | "quarterLabel" | "todayIso">;

export function PlanOverview({ cascade, commitments, quarterLabel, todayIso }: Props) {
  const ctx: Ctx = { commitments, quarterLabel, todayIso };
  const unlinked = cascade.orphanGoals.length > 0 || cascade.orphanPriorities.length > 0;
  if (cascade.sfas.length === 0 && !unlinked) {
    return <p className={styles.empty}>Nothing on the plan yet. Switch to Details to add to it.</p>;
  }

  return (
    <div className={styles.frame}>
      <PanZoomTree title="Goals & Priorities">
        <ul className={styles.sfaRow}>
          {cascade.sfas.map((sfa) => (
            <li key={sfa.id} className={styles.sfaCol}>
              <PlanItemLink kind="sfa" id={sfa.id} className={styles.sfaBox}>
                <span className={styles.sfaTitle}>{sfa.title}</span>
                <span className={styles.sfaMeta}>
                  Sponsor: {sfa.sponsor?.full_name ?? "No sponsor yet"}
                </span>
              </PlanItemLink>
              <Branch goals={sfa.goals} direct={sfa.priorities} ctx={ctx} />
            </li>
          ))}
          {unlinked ? (
            <li className={styles.sfaCol}>
              <div className={`${styles.sfaBox} ${styles.sfaBoxUnlinked}`}>
                <span className={styles.sfaTitle}>Not linked to a focus area</span>
              </div>
              <Branch
                goals={cascade.orphanGoals}
                direct={cascade.orphanPriorities}
                ctx={ctx}
              />
            </li>
          ) : null}
        </ul>
      </PanZoomTree>
    </div>
  );
}

// A focus area's goals side by side, and the priorities sitting
// directly under it (no goal) as one more column at the end, headed by
// a dashed box so the change from goal > priority shows here as it
// does in Details.
function Branch({
  goals,
  direct,
  ctx,
}: {
  goals: CascadeGoal[];
  direct: CascadePriority[];
  ctx: Ctx;
}) {
  if (goals.length === 0 && direct.length === 0) {
    return <p className={styles.nothing}>Nothing under this focus area yet.</p>;
  }
  return (
    <ul className={styles.goalRow}>
      {goals.map((goal) => (
        <li key={goal.id} className={styles.goalCol}>
          <PlanItemLink kind="goal" id={goal.id} className={styles.goalBox}>
            <span className={styles.eyebrow}>Goal</span>
            <span className={styles.goalTitle}>{goal.title}</span>
            <Meta name={goal.owner?.full_name} date={goal.target_date} />
          </PlanItemLink>
          {goal.priorities.length === 0 ? (
            <p className={styles.nothing}>
              {ctx.quarterLabel ? `No ${ctx.quarterLabel} priorities` : "No priorities"}
            </p>
          ) : (
            <Priorities priorities={goal.priorities} ctx={ctx} />
          )}
        </li>
      ))}
      {direct.length > 0 ? (
        <li className={styles.goalCol}>
          <div className={styles.directLabel} data-testid="plan-overview-direct">
            <span className={styles.eyebrow}>Not under a goal</span>
            <span className={styles.directCount}>
              {direct.length} {direct.length === 1 ? "priority" : "priorities"} linked straight to the
              focus area
            </span>
          </div>
          <Priorities priorities={direct} ctx={ctx} />
        </li>
      ) : null}
    </ul>
  );
}

function Priorities({ priorities, ctx }: { priorities: CascadePriority[]; ctx: Ctx }) {
  if (priorities.length === 0) return null;
  return (
    <ul className={styles.priorityStack}>
      {priorities.map((priority) => {
        const rows = byDueDate(ctx.commitments[priority.id] ?? []);
        return (
          <li key={priority.id} className={styles.priorityItem}>
            <PlanItemLink kind="priority" id={priority.id} className={styles.priorityBox}>
              <span className={styles.eyebrow}>Quarterly priority</span>
              <span className={styles.priorityTitle}>{priority.title}</span>
              <Meta name={priority.owner?.full_name} date={priority.due_date} />
            </PlanItemLink>
            {rows.length === 0 ? (
              <p className={styles.noCommitments}>No commitments yet</p>
            ) : (
              <ul className={styles.commitmentStack}>
                {rows.map((c) => {
                  const late = c.status === "open" && c.due_date < ctx.todayIso;
                  return (
                    <li
                      key={c.id}
                      className={styles.commitment}
                      data-status={c.status === "open" ? "open" : c.status.startsWith("kept") ? "kept" : "other"}
                      data-late={late ? "true" : undefined}
                    >
                      <span className={styles.commitmentText}>{c.description}</span>
                      <Meta
                        name={c.owner?.full_name}
                        date={c.due_date}
                        datePrefix={late ? "Late, was due " : ""}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Meta({
  name,
  date,
  datePrefix = "",
}: {
  name: string | null | undefined;
  date: string | null;
  datePrefix?: string;
}) {
  return (
    <span className={styles.meta}>
      {name ?? "Unassigned"}
      {date ? ` · ${datePrefix}${formatShortDate(date)}` : ""}
    </span>
  );
}
