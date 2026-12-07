"use client";

import { commitmentsKeptLabel } from "@/lib/facts/plan-progress";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  archiveGoalAction,
  archivePriorityAction,
  archiveSfaAction,
  completeGoalAction,
  completePriorityAction,
  updateGoalAction,
  updatePriorityAction,
  updateSfaAction,
} from "@/lib/plan/actions";
import type { CascadeGoal, CascadePriority, CascadeSfa } from "@/lib/plan/service";
import type { CascadeStatus } from "@/lib/types";
import type { CommitmentWithMeta } from "@/lib/commitments/service";
import { formatParentRef, parentRefOf } from "@/lib/plan/parent-ref";
import { orphanReason, orphanReasonLabel } from "@/lib/plan/orphan-reason";
import { mondayOf } from "@/lib/dates";
import type { Chip } from "@/lib/work/drawer-chips";
import { StatusChip } from "@/components/plan/StatusChip";
import { ProgressBar } from "@/components/plan/ProgressBar";
import { CompleteConfirmDialog } from "@/components/plan/CompleteConfirmDialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useOpenRecord } from "@/components/aimee/OpenRecord";
import { CommitmentRow } from "@/app/(app)/commitments/CommitmentRow";
import commitmentStyles from "@/app/(app)/commitments/commitments.module.css";
import { StatusPicker } from "@/app/(app)/plan/StatusPicker";
import { PriorityParentOptions } from "@/app/(app)/plan/PriorityParentOptions";
import { AddSfaForm } from "@/app/(app)/plan/AddSfaForm";
import { AddGoalForm } from "@/app/(app)/plan/AddGoalForm";
import { AddPriorityForm } from "@/app/(app)/plan/AddPriorityForm";
import type {
  NewCommitmentContext,
  NewPlanItem,
  PlanDrawerData,
  PlanItemKind,
  PlanItemRef,
} from "./context";
import styles from "./work-drawer.module.css";
import planStyles from "./plan-panels.module.css";

// A FOCUS AREA, GOAL OR PRIORITY IN THE WORK DRAWER (Jason, 2026-12-05).
//
// These were three pages (/plan/sfa, /plan/goal, /plan/priority), each
// a hero with an Edit toggle and a list of what sits under it. They
// open here now, from /plan and from the weekly meeting's Strategy
// step, so the plan stays on screen behind them. Everything the pages
// offered comes with them: the owner's status picker, an admin's
// Edit, Mark complete and Archive, and a priority's whole action plan.
//
// The data is the plan PlanView registered (context.ts), so nothing
// here fetches. A save refreshes the page, the page registers again,
// and the drawer shows the new data.
//
// Edits wait for Save, as everywhere in this drawer, and leaving with
// one unsaved asks first (the guard).

type Guard = { dirty: () => boolean; save: () => Promise<boolean> };
type GuardRef = React.MutableRefObject<Guard | null>;

export type FoundPlanItem =
  | { kind: "sfa"; item: CascadeSfa }
  | { kind: "goal"; item: CascadeGoal; sfa: CascadeSfa | null }
  | { kind: "priority"; item: CascadePriority; goal: CascadeGoal | null; sfa: CascadeSfa | null };

const LABELS: Record<PlanItemKind, string> = {
  sfa: "Focus area",
  goal: "Goal",
  priority: "Quarterly priority",
};

export function planItemLabel(kind: PlanItemKind): string {
  return LABELS[kind];
}

const STATUS_LABELS: Record<CascadeStatus, string> = {
  not_started: "Not started",
  on_track: "On track",
  behind: "Behind",
  complete: "Complete",
  ongoing: "Ongoing",
};

// Where an item sits in the cascade PlanView rendered, with its
// parents. null when it is not on screen: archived, or a priority in
// another quarter.
export function findPlanItem(plan: PlanDrawerData, ref: PlanItemRef): FoundPlanItem | null {
  const { sfas, orphanGoals, orphanPriorities } = plan.cascade;
  for (const sfa of sfas) {
    if (ref.kind === "sfa" && sfa.id === ref.id) return { kind: "sfa", item: sfa };
    for (const goal of sfa.goals) {
      if (ref.kind === "goal" && goal.id === ref.id) return { kind: "goal", item: goal, sfa };
      for (const p of goal.priorities) {
        if (ref.kind === "priority" && p.id === ref.id) return { kind: "priority", item: p, goal, sfa };
      }
    }
    for (const p of sfa.priorities) {
      if (ref.kind === "priority" && p.id === ref.id) return { kind: "priority", item: p, goal: null, sfa };
    }
  }
  for (const goal of orphanGoals) {
    if (ref.kind === "goal" && goal.id === ref.id) return { kind: "goal", item: goal, sfa: null };
    for (const p of goal.priorities) {
      if (ref.kind === "priority" && p.id === ref.id) return { kind: "priority", item: p, goal, sfa: null };
    }
  }
  for (const p of orphanPriorities) {
    if (ref.kind === "priority" && p.id === ref.id) return { kind: "priority", item: p, goal: null, sfa: null };
  }
  return null;
}

// The facts in the drawer's header: status, progress, whose it is.
export function planChips(found: FoundPlanItem, plan: PlanDrawerData): Chip[] {
  const chips: Chip[] = [];
  const { item } = found;
  const tone = item.status === "behind" ? "late" : item.status === "on_track" || item.status === "complete" ? "good" : "plain";
  chips.push({ label: STATUS_LABELS[item.status], tone });
  if (item.percent !== null) chips.push({ label: commitmentsKeptLabel(item.percent), tone: "plain" });
  if (found.kind === "sfa") {
    chips.push({ label: found.item.sponsor ? `Sponsor: ${found.item.sponsor.full_name}` : "No sponsor yet", tone: "plain" });
  } else {
    chips.push({ label: found.item.owner?.full_name ?? "Unassigned", tone: "plain" });
  }
  if (found.kind === "priority") {
    const quarter = plan.quarters.find((q) => q.id === found.item.quarter_id);
    if (quarter) chips.push({ label: quarter.label, tone: "plain" });
  }
  return chips;
}

type PanelProps = {
  found: FoundPlanItem;
  plan: PlanDrawerData;
  guard: GuardRef;
  // Open another plan item; back returns here.
  onOpenItem: (ref: PlanItemRef) => void;
  onAddItem: (item: NewPlanItem) => void;
  onAddCommitment: (ctx: NewCommitmentContext) => void;
  // The item left the plan (archived): close, or go back.
  onGone: () => void;
};

export function PlanItemPanel(props: PanelProps) {
  const { found } = props;
  if (found.kind === "priority") return <PriorityPanel {...props} found={found} />;
  if (found.kind === "goal") return <GoalPanel {...props} found={found} />;
  return <SfaPanel {...props} found={found} />;
}

// ---- A priority ------------------------------------------------------

function PriorityPanel({
  found,
  plan,
  guard,
  onOpenItem,
  onAddCommitment,
  onGone,
}: PanelProps & { found: Extract<FoundPlanItem, { kind: "priority" }> }) {
  const p = found.item;
  useOpenRecord("/plan/priority/[id]", p.id);
  const isOwner = p.owner_id !== null && p.owner_id === plan.currentUserId;
  const [editing, setEditing] = useState(false);
  const commitments = plan.commitments[p.id] ?? [];
  const orphan = !found.goal && !found.sfa ? orphanReason(p) : null;
  const quarter = plan.quarters.find((q) => q.id === p.quarter_id);

  return (
    <>
      {editing ? (
        <EditForm
          guard={guard}
          kind="priority"
          id={p.id}
          onDone={() => setEditing(false)}
        >
          <TitleField value={p.title} />
          <Field label="Parent" htmlFor="plan-edit-parent">
            <select
              id="plan-edit-parent"
              name="parent"
              defaultValue={formatParentRef(parentRefOf(p))}
              className={styles.select}
            >
              <PriorityParentOptions goalOptions={goalOptions(plan)} sfaOptions={sfaOptions(plan)} />
            </select>
          </Field>
          <div className={styles.pair}>
            <Field label="Quarter" htmlFor="plan-edit-quarter">
              <select id="plan-edit-quarter" name="quarter_id" defaultValue={p.quarter_id} className={styles.select}>
                {plan.quarters.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                    {q.status === "closed" ? " (closed)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <StatusField value={p.status} />
          </div>
          <div className={styles.pair}>
            <OwnerField name="owner_id" label="Owner" value={p.owner_id} plan={plan} empty="Unassigned" />
            <DateField name="due_date" label="Due date" value={p.due_date} />
          </div>
          <DescriptionField value={p.description} />
        </EditForm>
      ) : (
        <>
          <dl className={planStyles.facts}>
            <Fact label="Sits under">
              {found.goal ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenItem({ kind: "goal", id: found.goal!.id })}>
                  Goal: {found.goal.title}
                </button>
              ) : found.sfa ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenItem({ kind: "sfa", id: found.sfa!.id })}>
                  Focus area: {found.sfa.title}
                </button>
              ) : orphan ? (
                orphanReasonLabel(orphan)
              ) : (
                "Not linked to a goal or focus area"
              )}
            </Fact>
            <Fact label="Quarter">{quarter?.label ?? "None"}</Fact>
            <Fact label="Owner">{p.owner?.full_name ?? "Unassigned"}</Fact>
            <Fact label="Due">{p.due_date ?? "No date"}</Fact>
          </dl>
          {p.description ? <p className={styles.readText}>{p.description}</p> : null}
          <ProgressBar percent={p.percent} label="No commitments yet" kept="priority" />
          {isOwner && !plan.isAdmin ? <StatusPicker level="priority" id={p.id} current={p.status} /> : null}
          {plan.isAdmin ? (
            <AdminActions
              kind="priority"
              id={p.id}
              title={p.title}
              complete={p.status === "complete" ? null : completeBody(p.open_count)}
              archiveMessage="Commitments stay in history and can be restored later. The priority disappears from the plan cascade."
              onEdit={() => setEditing(true)}
              onGone={onGone}
            />
          ) : null}
        </>
      )}

      <ActionPlan priority={p} commitments={commitments} plan={plan} onAddCommitment={onAddCommitment} />
    </>
  );
}

function completeBody(openCount: number): ReactNode {
  return (
    <>
      <p>
        This marks the priority Complete
        {openCount > 0 ? (
          <>
            {" "}and closes{" "}
            <strong>
              {openCount} open {openCount === 1 ? "commitment" : "commitments"}
            </strong>{" "}
            as Kept.
          </>
        ) : (
          <>. There are no open commitments to close.</>
        )}
      </p>
      {openCount > 0 ? (
        <p style={{ margin: 0, color: "var(--text-muted)" }}>
          If any of those were not done, cancel and resolve them first.
        </p>
      ) : null}
    </>
  );
}

// The priority's commitments: what is still open first, then what was
// done, a week at a time, newest week first. The same rows as the
// Commitments page, so resolving, rescheduling and opening one work as
// they do there; opening one keeps a way back to this priority.
function ActionPlan({
  priority,
  commitments,
  plan,
  onAddCommitment,
}: {
  priority: CascadePriority;
  commitments: CommitmentWithMeta[];
  plan: PlanDrawerData;
  onAddCommitment: (ctx: NewCommitmentContext) => void;
}) {
  const open = commitments.filter((c) => c.status === "open");
  const done = commitments.filter((c) => c.status !== "open");
  const weeks = new Map<string, CommitmentWithMeta[]>();
  for (const c of [...done].reverse()) {
    if (!weeks.has(c.week_ending)) weeks.set(c.week_ending, []);
    weeks.get(c.week_ending)!.push(c);
  }

  return (
    <section className={styles.section} aria-labelledby="plan-action-plan">
      <div className={planStyles.sectionHead}>
        <h3 id="plan-action-plan" className={styles.sectionTitle}>
          Action plan
        </h3>
        {plan.canAddCommitment && plan.linkablePriorityIds.includes(priority.id) ? (
          <button
            type="button"
            className={planStyles.addButton}
            onClick={() =>
              onAddCommitment({
                roster: plan.roster,
                priorityOptions: [],
                functionalAreaOptions: [],
                thisFriday: plan.thisFriday,
                currentUserId: plan.currentUserId,
                isAdmin: plan.isAdmin,
                fixedPriorityId: priority.id,
              })
            }
          >
            + Add a commitment
          </button>
        ) : null}
      </div>
      {open.length === 0 ? (
        <p className={styles.muted}>Nothing open on this priority.</p>
      ) : (
        <ul className={commitmentStyles.rowList}>
          {open.map((c) => (
            <PlanCommitmentRow key={c.id} c={c} plan={plan} inDrawer />
          ))}
        </ul>
      )}
      {Array.from(weeks.entries()).map(([week, rows]) => (
        <div key={week}>
          <p className={planStyles.weekHead}>Done · week beginning {mondayOf(week)}</p>
          <ul className={commitmentStyles.rowList}>
            {rows.map((c) => (
              <PlanCommitmentRow key={c.id} c={c} plan={plan} inDrawer />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

// One commitment under a priority, in the drawer or on the plan
// itself. Its rights come from the server (canWriteOwnedRow).
export function PlanCommitmentRow({
  c,
  plan,
  inDrawer = false,
}: {
  c: CommitmentWithMeta;
  plan: Pick<PlanDrawerData, "writable" | "roster" | "todayIso" | "currentUserId" | "isAdmin">;
  inDrawer?: boolean;
}) {
  const mine = plan.writable.includes(c.id);
  return (
    <CommitmentRow
      commitment={c}
      priorityOptions={[]}
      roster={plan.roster}
      todayIso={plan.todayIso}
      canResolve={mine}
      canLink={false}
      canReassign={mine}
      currentUserId={plan.currentUserId}
      isAdmin={plan.isAdmin}
      hidePriority
      inDrawer={inDrawer}
      compact
    />
  );
}

// ---- A goal ------------------------------------------------------------

function GoalPanel({
  found,
  plan,
  guard,
  onOpenItem,
  onAddItem,
  onGone,
}: PanelProps & { found: Extract<FoundPlanItem, { kind: "goal" }> }) {
  const g = found.item;
  useOpenRecord("/plan/goal/[id]", g.id);
  const isOwner = g.owner_id !== null && g.owner_id === plan.currentUserId;
  const [editing, setEditing] = useState(false);
  const quarterLabel = plan.quarters.find((q) => q.id === plan.quarterId)?.label ?? null;

  return (
    <>
      {editing ? (
        <EditForm guard={guard} kind="goal" id={g.id} onDone={() => setEditing(false)}>
          <TitleField value={g.title} />
          <Field label="Focus area" htmlFor="plan-edit-sfa">
            <select id="plan-edit-sfa" name="sfa_id" defaultValue={g.sfa_id ?? ""} className={styles.select}>
              <option value="">Not linked</option>
              {sfaOptions(plan).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </Field>
          <div className={styles.pair}>
            <OwnerField name="owner_id" label="Owner" value={g.owner_id} plan={plan} empty="Unassigned" />
            <DateField name="target_date" label="Target date" value={g.target_date} />
          </div>
          <StatusField value={g.status} />
          <DescriptionField value={g.description} />
        </EditForm>
      ) : (
        <>
          <dl className={planStyles.facts}>
            <Fact label="Focus area">
              {found.sfa ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenItem({ kind: "sfa", id: found.sfa!.id })}>
                  {found.sfa.title}
                </button>
              ) : (
                "Not linked to a focus area"
              )}
            </Fact>
            <Fact label="Owner">{g.owner?.full_name ?? "Unassigned"}</Fact>
            <Fact label="Target">{g.target_date ?? "No date"}</Fact>
          </dl>
          {g.description ? <p className={styles.readText}>{g.description}</p> : null}
          <ProgressBar percent={g.percent} label="No priorities yet" kept="goal" />
          {isOwner && !plan.isAdmin ? <StatusPicker level="goal" id={g.id} current={g.status} /> : null}
          {plan.isAdmin ? (
            <AdminActions
              kind="goal"
              id={g.id}
              title={g.title}
              complete={
                g.status === "complete" ? null : (
                  <p>
                    This marks the goal Complete, marks every active priority under it Complete, in any quarter,
                    and closes their open commitments as Kept.
                  </p>
                )
              }
              archiveMessage="Priorities and commitments under this goal stay intact and can be restored later. The goal disappears from the plan cascade."
              onEdit={() => setEditing(true)}
              onGone={onGone}
            />
          ) : null}
        </>
      )}

      <section className={styles.section} aria-labelledby="plan-goal-children">
        <div className={planStyles.sectionHead}>
          <h3 id="plan-goal-children" className={styles.sectionTitle}>
            {quarterLabel ? `Priorities in ${quarterLabel}` : "Priorities"}
          </h3>
          {plan.isAdmin && plan.quarterId ? (
            <button
              type="button"
              className={planStyles.addButton}
              onClick={() => onAddItem({ what: "priority", parent: formatParentRef({ kind: "goal", id: g.id }) })}
            >
              + Add a priority
            </button>
          ) : null}
        </div>
        <ChildList
          empty="No priorities under this goal this quarter."
          rows={g.priorities.map((p) => ({ ref: { kind: "priority", id: p.id }, title: p.title, status: p.status, percent: p.percent }))}
          onOpen={onOpenItem}
        />
      </section>
    </>
  );
}

// ---- A focus area -----------------------------------------------------

function SfaPanel({
  found,
  plan,
  guard,
  onOpenItem,
  onAddItem,
  onGone,
}: PanelProps & { found: Extract<FoundPlanItem, { kind: "sfa" }> }) {
  const s = found.item;
  useOpenRecord("/plan/sfa/[id]", s.id);
  const isSponsor = s.sponsor_id !== null && s.sponsor_id === plan.currentUserId;
  const [editing, setEditing] = useState(false);

  return (
    <>
      {editing ? (
        <EditForm guard={guard} kind="sfa" id={s.id} onDone={() => setEditing(false)}>
          <TitleField value={s.title} />
          <div className={styles.pair}>
            <OwnerField name="sponsor_id" label="Sponsor" value={s.sponsor_id} plan={plan} empty="No sponsor yet" />
            <StatusField value={s.status} />
          </div>
          <DescriptionField value={s.description} />
        </EditForm>
      ) : (
        <>
          <dl className={planStyles.facts}>
            <Fact label="Sponsor">{s.sponsor?.full_name ?? "No sponsor yet"}</Fact>
          </dl>
          {s.description ? <p className={styles.readText}>{s.description}</p> : null}
          <ProgressBar percent={s.percent} label="No progress yet" kept="focusArea" />
          {isSponsor && !plan.isAdmin ? <StatusPicker level="sfa" id={s.id} current={s.status} /> : null}
          {plan.isAdmin ? (
            <AdminActions
              kind="sfa"
              id={s.id}
              title={s.title}
              complete={null}
              archiveMessage="The focus area leaves the plan, and its completed goals are archived with it. Goals still in progress stay on the plan under Goals without a focus area. Nothing is deleted."
              onEdit={() => setEditing(true)}
              onGone={onGone}
            />
          ) : null}
        </>
      )}

      <section className={styles.section} aria-labelledby="plan-sfa-children">
        <div className={planStyles.sectionHead}>
          <h3 id="plan-sfa-children" className={styles.sectionTitle}>
            Goals and priorities
          </h3>
          {plan.isAdmin ? (
            <span className={planStyles.addPair}>
              <button
                type="button"
                className={planStyles.addButton}
                onClick={() => onAddItem({ what: "goal", parent: formatParentRef({ kind: "sfa", id: s.id }) })}
              >
                + Add a goal
              </button>
              {plan.quarterId ? (
                <button
                  type="button"
                  className={planStyles.addButton}
                  onClick={() => onAddItem({ what: "priority", parent: formatParentRef({ kind: "sfa", id: s.id }) })}
                >
                  + Add a priority
                </button>
              ) : null}
            </span>
          ) : null}
        </div>
        <ChildList
          empty="Nothing under this focus area yet."
          rows={[
            ...s.goals.map((g) => ({ ref: { kind: "goal" as const, id: g.id }, title: g.title, status: g.status, percent: g.percent })),
            ...s.priorities.map((p) => ({ ref: { kind: "priority" as const, id: p.id }, title: p.title, status: p.status, percent: p.percent })),
          ]}
          onOpen={onOpenItem}
        />
      </section>
    </>
  );
}

// ---- What the three share ------------------------------------------------

function ChildList({
  rows,
  empty,
  onOpen,
}: {
  rows: Array<{ ref: PlanItemRef; title: string; status: CascadeStatus; percent: number | null }>;
  empty: string;
  onOpen: (ref: PlanItemRef) => void;
}) {
  if (rows.length === 0) return <p className={styles.muted}>{empty}</p>;
  return (
    <ul className={planStyles.childList}>
      {rows.map((r) => (
        <li key={`${r.ref.kind}:${r.ref.id}`} className={planStyles.childRow}>
          <button type="button" className={planStyles.childOpen} onClick={() => onOpen(r.ref)}>
            <span className={planStyles.childKind}>{LABELS[r.ref.kind]}</span>
            <span className={planStyles.childTitle}>{r.title}</span>
          </button>
          <span className={planStyles.childEnd}>
            <StatusChip status={r.status} />
            <ProgressBar percent={r.percent} label="No progress yet" kept={r.ref.kind === "sfa" ? "focusArea" : r.ref.kind} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={planStyles.fact}>
      <dt className={styles.label}>{label}</dt>
      <dd className={planStyles.factValue}>{children}</dd>
    </div>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <label htmlFor={htmlFor} className={styles.label}>
        {label}
      </label>
      {children}
    </div>
  );
}

function TitleField({ value }: { value: string }) {
  return (
    <Field label="Title" htmlFor="plan-edit-title">
      <textarea id="plan-edit-title" name="title" defaultValue={value} required rows={2} className={styles.textarea} />
    </Field>
  );
}

function StatusField({ value }: { value: CascadeStatus }) {
  return (
    <Field label="Status" htmlFor="plan-edit-status">
      <select id="plan-edit-status" name="status" defaultValue={value} className={styles.select}>
        {Object.entries(STATUS_LABELS).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}

function OwnerField({
  name,
  label,
  value,
  plan,
  empty,
}: {
  name: string;
  label: string;
  value: string | null;
  plan: PlanDrawerData;
  empty: string;
}) {
  const known = value === null || plan.planPeople.some((p) => p.id === value);
  return (
    <Field label={label} htmlFor={`plan-edit-${name}`}>
      <select id={`plan-edit-${name}`} name={name} defaultValue={value ?? ""} className={styles.select}>
        <option value="">{empty}</option>
        {/* Someone who has left the team still holds it until changed. */}
        {!known ? <option value={value!}>Someone no longer on the team</option> : null}
        {plan.planPeople.map((p) => (
          <option key={p.id} value={p.id}>
            {p.full_name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function DateField({ name, label, value }: { name: string; label: string; value: string | null }) {
  return (
    <Field label={label} htmlFor={`plan-edit-${name}`}>
      <input id={`plan-edit-${name}`} name={name} type="date" defaultValue={value ?? ""} className={styles.date} />
    </Field>
  );
}

function DescriptionField({ value }: { value: string | null }) {
  return (
    <Field label="Description" htmlFor="plan-edit-description">
      <textarea id="plan-edit-description" name="description" defaultValue={value ?? ""} rows={4} className={styles.textarea} />
    </Field>
  );
}

const UPDATE = {
  sfa: updateSfaAction,
  goal: updateGoalAction,
  priority: updatePriorityAction,
} as const;

// The edit form for any of the three: its fields are the children.
// Save sends them to the item's update action; Cancel goes back to the
// read view. While anything is changed and unsaved, leaving the drawer
// asks first.
function EditForm({
  guard,
  kind,
  id,
  onDone,
  children,
}: {
  guard: GuardRef;
  kind: PlanItemKind;
  id: string;
  onDone: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<boolean> {
    const form = formRef.current;
    if (!form) return true;
    if (!form.reportValidity()) return false;
    const fd = new FormData(form);
    fd.set("id", id);
    setPending(true);
    setError(null);
    const result = await UPDATE[kind](undefined, fd);
    setPending(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    setDirty(false);
    guard.current = null;
    router.refresh();
    onDone();
    return true;
  }

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    guard.current = { dirty: () => dirtyRef.current, save: () => saveRef.current() };
    return () => {
      guard.current = null;
    };
  }, [guard]);

  return (
    <form
      ref={formRef}
      className={styles.fields}
      onChange={() => setDirty(true)}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={pending} className={planStyles.fieldset}>
        {children}
      </fieldset>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <div className={planStyles.actions}>
        <button type="submit" className={styles.save} disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className={planStyles.ghost}
          disabled={pending}
          onClick={() => {
            setDirty(false);
            onDone();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

const ARCHIVE = {
  sfa: archiveSfaAction,
  goal: archiveGoalAction,
  priority: archivePriorityAction,
} as const;

// Edit, Mark complete (goals and priorities) and Archive, for a
// company's admins. `complete` is the confirmation's body, or null
// where there is nothing to complete.
function AdminActions({
  kind,
  id,
  title,
  complete,
  archiveMessage,
  onEdit,
  onGone,
}: {
  kind: PlanItemKind;
  id: string;
  title: string;
  complete: ReactNode | null;
  archiveMessage: string;
  onEdit: () => void;
  onGone: () => void;
}) {
  const router = useRouter();
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completing, startComplete] = useTransition();
  const [archiving, startArchive] = useTransition();
  const label = LABELS[kind].toLowerCase().replace("quarterly ", "");

  function runComplete() {
    setError(null);
    startComplete(async () => {
      const result = kind === "goal" ? await completeGoalAction(id) : await completePriorityAction(id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setConfirmComplete(false);
      router.refresh();
    });
  }

  function runArchive() {
    setConfirmArchive(false);
    setError(null);
    startArchive(async () => {
      const result = await ARCHIVE[kind](id, true);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onGone();
    });
  }

  return (
    <>
      <div className={planStyles.actions}>
        <button type="button" className={planStyles.ghost} onClick={onEdit} disabled={archiving}>
          Edit
        </button>
        {complete ? (
          <button type="button" className={planStyles.ghost} onClick={() => setConfirmComplete(true)} disabled={archiving}>
            Mark complete
          </button>
        ) : null}
        <button type="button" className={planStyles.danger} onClick={() => setConfirmArchive(true)} disabled={archiving}>
          {archiving ? "Archiving…" : "Archive"}
        </button>
      </div>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmArchive}
        title={`Archive "${title}"?`}
        message={archiveMessage}
        confirmLabel="Archive"
        tone="danger"
        onConfirm={runArchive}
        onCancel={() => setConfirmArchive(false)}
        pending={archiving}
      />
      {complete ? (
        <CompleteConfirmDialog
          open={confirmComplete}
          title={`Mark ${label} complete?`}
          body={
            <>
              {complete}
              {error ? (
                <p role="alert" style={{ margin: 0, color: "var(--aims-danger)" }}>
                  {error}
                </p>
              ) : null}
            </>
          }
          confirmLabel="Complete it"
          pending={completing}
          onConfirm={runComplete}
          onCancel={() => {
            if (!completing) {
              setConfirmComplete(false);
              setError(null);
            }
          }}
        />
      ) : null}
    </>
  );
}

function sfaOptions(plan: PlanDrawerData) {
  return plan.cascade.sfas.map((s) => ({ id: s.id, title: s.title }));
}

function goalOptions(plan: PlanDrawerData) {
  return [
    ...plan.cascade.sfas.flatMap((s) => s.goals.map((g) => ({ id: g.id, title: g.title }))),
    ...plan.cascade.orphanGoals.map((g) => ({ id: g.id, title: g.title })),
  ];
}

// ---- Adding a focus area, goal or priority ------------------------------

// The plan's own add forms, in the drawer. Each asks for a refresh when
// it succeeds; `onAdded` lets the drawer move on. Leaving one half
// filled in asks first, as every drawer does.
export function NewPlanItemPanel({
  item,
  plan,
  guard,
  onAdded,
}: {
  item: NewPlanItem;
  plan: PlanDrawerData;
  guard: GuardRef;
  onAdded: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const touched = useRef(false);

  useEffect(() => {
    guard.current = {
      dirty: () => touched.current,
      // Save means "add it": submit the form and stay, so its result
      // (or its error) is what the person sees next.
      save: async () => {
        wrapRef.current?.querySelector("form")?.requestSubmit();
        return false;
      },
    };
    return () => {
      guard.current = null;
    };
  }, [guard]);

  const sfaId = item.parent.startsWith("sfa:") ? item.parent.slice(4) : null;

  return (
    <div
      ref={wrapRef}
      onInput={() => {
        touched.current = true;
      }}
      data-testid={`add-${item.what}-form`}
    >
      {item.what === "sfa" ? (
        <AddSfaForm people={plan.planPeople} onAdded={onAdded} />
      ) : item.what === "goal" ? (
        <AddGoalForm defaultSfaId={sfaId} sfaOptions={sfaOptions(plan)} people={plan.planPeople} onAdded={onAdded} />
      ) : plan.quarterId ? (
        <AddPriorityForm
          quarterId={plan.quarterId}
          defaultParent={item.parent}
          goalOptions={goalOptions(plan)}
          sfaOptions={sfaOptions(plan)}
          people={plan.planPeople}
          onAdded={onAdded}
        />
      ) : (
        <p className={styles.muted}>Open a quarter to add priorities.</p>
      )}
    </div>
  );
}
