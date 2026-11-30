"use client";

import Link from "next/link";
import { BACK_TO_MEETING } from "@/lib/meeting/return";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import { StatusChip } from "@/components/plan/StatusChip";
import { ProgressBar } from "@/components/plan/ProgressBar";
import {
  archivePriorityAction,
  completePriorityAction,
  updatePriorityAction,
  type PlanResult,
} from "@/lib/plan/actions";
import type {
  AnnualGoal,
  CascadeStatus,
  Priority,
  Profile,
  Quarter,
  StrategicFocusArea,
} from "@/lib/types";
import { CompleteConfirmDialog } from "@/components/plan/CompleteConfirmDialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusPicker } from "../../StatusPicker";
import { planHrefForGoal, planHrefForSfa } from "../../cascade-anchor";
import { formatParentRef, parentRefOf } from "@/lib/plan/parent-ref";
import { PriorityParentOptions } from "../../PriorityParentOptions";
import heroStyles from "@/components/plan/DetailHero.module.css";
import styles from "../../plan-detail.module.css";
import {
  orphanReason,
  orphanReasonLabel,
  orphanReasonNote,
} from "@/lib/plan/orphan-reason";

// Priority hero card with an inline read/edit toggle. Mirrors SFA and
// Goal hero patterns — Edit at the bottom flips fields into inputs,
// Save closes on success.

const STATUS_LABELS: Record<CascadeStatus, string> = {
  not_started: "Not started",
  on_track: "On track",
  behind: "Behind",
  complete: "Complete",
  ongoing: "Ongoing",
};

const INITIAL: PlanResult<Priority> = { ok: false, message: "" };

export type PriorityHeroPanelProps = {
  priority: Priority;
  people: Pick<Profile, "id" | "full_name">[];
  goalOptions: Pick<AnnualGoal, "id" | "title">[];
  sfaOptions: Pick<StrategicFocusArea, "id" | "title">[];
  quarters: Array<{ id: string; label: string; status: string }>;
  // Exactly one of these is ever set — a priority has one parent or
  // none (`priorities_parent_exclusive`).
  goal: Pick<AnnualGoal, "id" | "title"> | null;
  sfa: Pick<StrategicFocusArea, "id" | "title"> | null;
  quarter: Pick<Quarter, "id" | "label"> | null;
  owner: Pick<Profile, "id" | "full_name"> | null;
  progressPercent: number | null;
  openCommitmentsCount: number;
  isAdmin: boolean;
  isOwner: boolean;
  // The weekly meeting's address when this page was opened from it
  // (lib/meeting/return.ts): the crumb goes back there instead.
  meetingBack?: string | null;
};

export function PriorityHeroPanel({
  priority,
  people,
  goalOptions,
  sfaOptions,
  quarters,
  goal,
  sfa,
  quarter,
  owner,
  progressPercent,
  openCommitmentsCount,
  isAdmin,
  isOwner,
  meetingBack = null,
}: PriorityHeroPanelProps) {
  const router = useRouter();
  // Only when BOTH resolved parents are null and the row still names
  // one. getPriorityDetail nulls an archived parent, so that pair is
  // exactly "the parent was archived".
  const orphan = !goal && !sfa ? orphanReason(priority) : null;
  const orphanLabel = orphan ? orphanReasonLabel(orphan) : null;
  const orphanNote = orphan ? orphanReasonNote(orphan) : null;
  const [editing, setEditing] = useState(false);
  const [confirmingComplete, setConfirmingComplete] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [completePending, startComplete] = useTransition();
  const [archiving, startArchive] = useTransition();
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [state, formAction, pending] = useActionState<
    PlanResult<Priority>,
    FormData
  >(updatePriorityAction, INITIAL);

  function runArchive() {
    setConfirmArchive(false);
    setArchiveError(null);
    startArchive(async () => {
      const result = await archivePriorityAction(priority.id, true);
      if (!result.ok) {
        setArchiveError(result.message);
        return;
      }
      router.push("/plan");
      router.refresh();
    });
  }

  const errorMessage =
    state && "ok" in state && !state.ok && state.message ? state.message : null;
  const saved = state && "ok" in state && state.ok;

  useEffect(() => {
    if (saved && !pending && editing) setEditing(false);
  }, [saved, pending, editing]);

  function runComplete() {
    setCompleteError(null);
    startComplete(async () => {
      const result = await completePriorityAction(priority.id);
      if (!result.ok) {
        setCompleteError(result.message);
      } else {
        setConfirmingComplete(false);
      }
    });
  }

  const alreadyComplete = priority.status === "complete";

  return (
    <div className={heroStyles.wrap}>
      <div className={heroStyles.band}>
        <div className={heroStyles.bandInner}>
          {/* Back to whichever parent this hangs off, positioned on
              that row in the cascade. A priority with no parent goes
              to the top of /plan, where its Standalone section is. */}
          <Link
            href={
              meetingBack ??
              (goal
                ? planHrefForGoal(goal.id)
                : sfa
                  ? planHrefForSfa(sfa.id)
                  : "/plan")
            }
            className={heroStyles.crumb}
          >
            ← {meetingBack ? BACK_TO_MEETING : goal ? "Back to goal" : sfa ? "Back to focus area" : "Back to plan"}
          </Link>
        </div>
        <div className={heroStyles.eyebrow}>Priority</div>
            <h1 className={heroStyles.title}>{priority.title}</h1>
            <span className="aims-rule" aria-hidden="true" />
            <div className={heroStyles.meta}>
              {goal ? (
                <Link
                  href={`/plan/goal/${goal.id}`}
                  className={styles.rowTitle}
                >
                  Goal: {goal.title}
                </Link>
              ) : sfa ? (
                <Link href={`/plan/sfa/${sfa.id}`} className={styles.rowTitle}>
                  Focus area: {sfa.title}
                </Link>
              ) : orphanLabel ? (
                /* It HAD a parent. getPriorityDetail resolves an
                   archived one to null so nothing links to a goal the
                   plan has stopped showing, but "Not linked to a goal
                   or focus area" would then read as though nobody had
                   ever bothered. Say which. */
                <span className={styles.orphanReasonChip} title={orphanNote ?? undefined}>
                  {orphanLabel}
                </span>
              ) : (
                <span>Not linked to a goal or focus area</span>
              )}
              <span>·</span>
              <span>Quarter: {quarter?.label ?? "—"}</span>
              <span>·</span>
              <span>Owner: {owner?.full_name ?? "Unassigned"}</span>
              {priority.due_date ? (
                <>
                  <span>·</span>
                  <span>Due {priority.due_date}</span>
                </>
              ) : null}
            </div>
      </div>

      <div className={heroStyles.card}>
        {/* The card's title on its navy band (Jason, 2026-11-29). */}
        <h2 className={heroStyles.cardTitle}>{editing ? "Edit this priority" : "Status"}</h2>
        {editing ? (
          <form action={formAction} className={styles.form}>
            <input type="hidden" name="id" value={priority.id} />

            <div className={styles.fieldWide}>
              <label htmlFor="priority-title" className={styles.label}>
                Title
              </label>
              <input
                id="priority-title"
                name="title"
                defaultValue={priority.title}
                required
                className={styles.inlineTitleInput}
                disabled={pending}
                autoFocus
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="priority-parent" className={styles.label}>
                Parent
              </label>
              <select
                id="priority-parent"
                name="parent"
                defaultValue={formatParentRef(parentRefOf(priority))}
                className={styles.select}
                disabled={pending}
              >
                <PriorityParentOptions
                  goalOptions={goalOptions}
                  sfaOptions={sfaOptions}
                />
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="priority-quarter" className={styles.label}>
                Quarter
              </label>
              <select
                id="priority-quarter"
                name="quarter_id"
                defaultValue={priority.quarter_id}
                className={styles.select}
                disabled={pending}
              >
                {quarters.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label} {q.status === "closed" ? "(closed)" : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="priority-owner" className={styles.label}>
                Owner
              </label>
              <select
                id="priority-owner"
                name="owner_id"
                defaultValue={priority.owner_id ?? ""}
                className={styles.select}
                disabled={pending}
              >
                <option value="">Unassigned</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.full_name}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="priority-due" className={styles.label}>
                Due date
              </label>
              <input
                id="priority-due"
                name="due_date"
                type="date"
                defaultValue={priority.due_date ?? ""}
                className={styles.input}
                disabled={pending}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="priority-status" className={styles.label}>
                Status
              </label>
              <select
                id="priority-status"
                name="status"
                defaultValue={priority.status}
                className={styles.select}
                disabled={pending}
              >
                {Object.entries(STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.fieldWide}>
              <label htmlFor="priority-description" className={styles.label}>
                Description
              </label>
              <textarea
                id="priority-description"
                name="description"
                defaultValue={priority.description ?? ""}
                rows={4}
                className={styles.textarea}
                disabled={pending}
              />
            </div>

            {errorMessage ? (
              <p role="alert" className={styles.errorMessage}>
                {errorMessage}
              </p>
            ) : null}

            <div className={styles.submitRow}>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={() => setEditing(false)}
                disabled={pending}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={pending}
              >
                {pending ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className={heroStyles.stateRow}>
              <StatusChip status={priority.status} />
              <div className={heroStyles.stateProgress}>
                <ProgressBar
                  percent={progressPercent}
                  label="No commitments yet"
                />
              </div>
            </div>
            <div className={heroStyles.body}>
              {priority.description ? (
                <p className={styles.bodyText}>{priority.description}</p>
              ) : null}

              {isOwner && !isAdmin ? (
                <StatusPicker
                  level="priority"
                  id={priority.id}
                  current={priority.status}
                />
              ) : null}

              {isAdmin ? (
                <div className={styles.editTrigger}>
                  {!alreadyComplete ? (
                    <button
                      type="button"
                      className={styles.editLink}
                      onClick={() => setConfirmingComplete(true)}
                      disabled={archiving}
                    >
                      Mark complete
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={styles.editLink}
                    onClick={() => setEditing(true)}
                    disabled={archiving}
                  >
                    Edit priority
                  </button>
                  <button
                    type="button"
                    className={styles.archiveLink}
                    onClick={() => setConfirmArchive(true)}
                    disabled={archiving}
                  >
                    {archiving ? "Archiving…" : "Archive"}
                  </button>
                </div>
              ) : null}
              {archiveError ? (
                <p role="alert" className={styles.errorMessage}>
                  {archiveError}
                </p>
              ) : null}
            </div>

            <ConfirmDialog
              open={confirmArchive}
              title={`Archive "${priority.title}"?`}
              message="Commitments stay in history and can be restored later. The priority disappears from the plan cascade."
              confirmLabel="Archive"
              tone="danger"
              onConfirm={runArchive}
              onCancel={() => setConfirmArchive(false)}
              pending={archiving}
            />
          </>
        )}
      </div>

      <CompleteConfirmDialog
        open={confirmingComplete}
        title="Mark priority complete?"
        body={
          <>
            <p>
              This marks the priority Complete
              {openCommitmentsCount > 0 ? (
                <>
                  {" "}
                  and closes{" "}
                  <strong>
                    {openCommitmentsCount} open{" "}
                    {openCommitmentsCount === 1 ? "commitment" : "commitments"}
                  </strong>{" "}
                  as Kept.
                </>
              ) : (
                <>. There are no open commitments to close.</>
              )}
            </p>
            {openCommitmentsCount > 0 ? (
              <p style={{ margin: 0, color: "var(--text-muted)" }}>
                If any of those commitments were actually abandoned, cancel and
                resolve them as Missed with a reason first.
              </p>
            ) : null}
            {completeError ? (
              <p role="alert" style={{ margin: 0, color: "var(--aims-danger)" }}>
                {completeError}
              </p>
            ) : null}
          </>
        }
        confirmLabel="Complete it"
        pending={completePending}
        onConfirm={runComplete}
        onCancel={() => {
          if (!completePending) {
            setConfirmingComplete(false);
            setCompleteError(null);
          }
        }}
      />
    </div>
  );
}
