"use client";

import { OwnerAvatar } from "@/components/plan/OwnerAvatar";
import Link from "next/link";
import { useState, useTransition, useMemo, useEffect } from "react";
import {
  deleteCommitmentAction,
  undeleteCommitmentAction,
  markKeptAction,
  markMissedAction,
  parkCommitmentAction,
  reassignCommitmentAction,
  rescheduleCommitmentAction,
  stopRepeatingAction,
  unmarkKeptAction,
  unmarkMissedAction,
  unparkCommitmentAction,
  updateCommitmentDescriptionAction,
} from "@/lib/commitments/actions";
import { CommitmentResolutionChip } from "@/components/plan/CommitmentResolutionChip";
import { dueLabel, BY_NEXT_MEETING_TITLE } from "@/lib/commitments/due-label";
import type { Priority, Profile } from "@/lib/types";
import type { CommitmentWithMeta } from "@/lib/commitments/service";
import { CommitmentLinkChip } from "@/components/plan/CommitmentLinkChip";
import { OwnerPicker } from "./OwnerPicker";
import { ClarityChip, clarityState } from "./ClarityStrip";
import { ClarityDrawer } from "./ClarityDrawer";
import styles from "./commitments.module.css";
import { NeedsRewordingTag } from "@/components/ui/NeedsRewordingTag";
import { useMenuButton } from "@/components/ui/useMenuButton";
import {
  useRegisterCommitment,
  useWorkDrawer,
} from "@/components/work-drawer/context";

// A single commitment row.
//
// Resolution model (migration 0139):
//   open          — still to do.
//   kept_on_time  — completed on/before the due date. Green ✓.
//   kept_late     — completed after the due date. Green ✓ with a
//                   small clock badge — same "did the work" signal,
//                   never styled as failure.
//   missed        — not done. Red ✕.
//
// The circle at the left is a *menu trigger*. Menu contents depend
// on state and the caller's role:
//   open + on-time      → Mark kept · Reschedule · Park
//   open + overdue      → Mark kept (records late) · Mark missed ·
//                         Reschedule · Park
//   kept_* / missed     → Reopen
// Ongoing (weekly) rows always sit in the open bucket — resolving
// records the occurrence + rolls the due_date forward one week; the
// menu also carries a "Stop repeating" affordance.
//
// Reason prompts:
//   - Owners marking missed: reason required.
//   - Owners marking late-keep: reason optional (ghost Skip button).
//   - Owners rescheduling: reason required.
//   - Admins / guides on any of the above: no reason prompt at all
//     — they typically resolve during the weekly meeting on
//     someone else's behalf.

export type CommitmentRowProps = {
  commitment: CommitmentWithMeta;
  priorityOptions: Array<Pick<Priority, "id" | "title">>;
  // Functional area options for LinkChip's menu. Defaults to empty
  // when the caller doesn't have them handy (e.g. legacy sites that
  // don't yet pass this — they'll only see priority + none in the
  // menu until wired up).
  functionalAreaOptions?: Array<{ id: string; title: string }>;
  roster: Array<Pick<Profile, "id" | "full_name">>;
  todayIso: string;
  canResolve: boolean;
  canLink: boolean;
  canReassign: boolean;
  currentUserId: string;
  isAdmin: boolean;
  // Only used on Guide HQ, where the caller's commitments span
  // many companies and each row needs to say which. Left off on
  // /commitments (single-tenant context) so the row stays lean.
  companyLabel?: string;
  // Priority detail pages hide the priority cell — every row is
  // already known to belong to the current priority, so the column
  // is pure noise. A hidden placeholder still renders so the
  // nth-child grid area mapping (used on mobile) stays intact.
  hidePriority?: boolean;
  // Inside the work drawer (an issue's commitments): the stacked
  // layout, since the drawer is narrow, and no clarity editor, since
  // that is a drawer of its own and drawers never stack.
  inDrawer?: boolean;
  // The stacked layout without the rest of inDrawer: the text on its
  // own line, owner, date and status under it. For a list nested in a
  // card, like a priority's action plan on /plan.
  compact?: boolean;
  // Look-only: no resolve, delete, rewording, linking or reassigning,
  // whatever isAdmin says. The sysadmin's view of another guide's HQ
  // (/admin/guides/[id]/hq) passes it with isAdmin on, and isAdmin
  // alone would hand it delete and rewording on someone else's rows.
  // The drawer this row opens gets it too. App-level only: RLS is
  // unchanged.
  readOnly?: boolean;
};

export function CommitmentRow({
  commitment,
  priorityOptions,
  functionalAreaOptions = [],
  roster,
  todayIso,
  canResolve: canResolveProp,
  canLink: canLinkProp,
  canReassign: canReassignProp,
  currentUserId,
  isAdmin,
  companyLabel,
  hidePriority,
  inDrawer = false,
  compact = false,
  readOnly = false,
}: CommitmentRowProps) {
  const canResolve = canResolveProp && !readOnly;
  const canLink = canLinkProp && !readOnly;
  const canReassign = canReassignProp && !readOnly;
  // The work drawer reads this row's data from here, so a drawer open
  // on it shows the same commitment the row does, refreshed with it.
  const workDrawer = useWorkDrawer();
  useRegisterCommitment(commitment, {
    roster,
    priorityOptions,
    functionalAreaOptions,
    todayIso,
    canResolve,
    canLink,
    canReassign,
    currentUserId,
    isAdmin,
    readOnly,
  });
  const [showReason, setShowReason] = useState(false);
  const [reason, setReason] = useState("");
  // "late" reason strip is a distinct flow — the owner might still
  // want to log context ("stuck on X for two days") even though the
  // work landed.
  const [showLateReason, setShowLateReason] = useState(false);
  const [lateReason, setLateReason] = useState("");
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState(commitment.due_date);
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [showUnpark, setShowUnpark] = useState(false);
  const [unparkDate, setUnparkDate] = useState(todayIso);
  const [pickingOwner, setPickingOwner] = useState(false);
  const [showClarity, setShowClarity] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState(
    commitment.description,
  );

  const [justResolved, setJustResolved] = useState<
    null | "kept_on_time" | "kept_late" | "missed" | "parked"
  >(null);
  useEffect(() => {
    if (!justResolved) return;
    const t = setTimeout(() => setJustResolved(null), 30000);
    return () => clearTimeout(t);
  }, [justResolved]);

  const isOpen = commitment.status === "open";
  const isParked = commitment.parked_at !== null;
  const isKeptOnTime = commitment.status === "kept_on_time";
  const isKeptLate = commitment.status === "kept_late";
  const isKept = isKeptOnTime || isKeptLate;
  const isMissed = commitment.status === "missed";
  // Still open when its issue was resolved (0342). Finished, but
  // neither kept nor missed, and nothing to do from here: no menu.
  const isClosedWithIssue = commitment.status === "closed_with_issue";
  const isOverdue = isOpen && !isParked && commitment.due_date < todayIso;
  const isOngoing = commitment.is_ongoing;

  // The circle's actions menu. useMenuButton owns the keyboard: open
  // focuses the first action, the arrows move, Escape returns to the
  // circle, Tab leaves from it. Before, focus stayed on the circle and
  // "Mark kept" was seven Tabs away, past Delete.
  const actionMenu = useMenuButton();
  const { open: showActionMenu, setOpen: setShowActionMenu } = actionMenu;

  // ---- Server calls ----
  function markKept(
    reasonInput?: string | null,
    resolveAs?: "on_time" | "late",
  ) {
    setError(null);
    startTransition(async () => {
      const result = await markKeptAction(commitment.id, {
        reason: reasonInput ?? null,
        resolveAs,
      });
      if (!result.ok) {
        setError(result.message);
      } else {
        // Server decides on-time vs late (or trusts the admin
        // override); reflect what we know from the returned row so
        // the undo chip picks the right verb.
        setShowLateReason(false);
        setLateReason("");
        setJustResolved(
          result.commitment.status === "kept_late"
            ? "kept_late"
            : "kept_on_time",
        );
      }
    });
  }

  function unmarkKept() {
    setError(null);
    startTransition(async () => {
      const result = await unmarkKeptAction(commitment.id);
      if (!result.ok) setError(result.message);
      else setJustResolved(null);
    });
  }

  function unmarkMissed() {
    setError(null);
    startTransition(async () => {
      const result = await unmarkMissedAction(commitment.id);
      if (!result.ok) setError(result.message);
      else setJustResolved(null);
    });
  }

  function submitMissed() {
    setError(null);
    startTransition(async () => {
      const result = await markMissedAction(
        commitment.id,
        reason.trim() || null,
      );
      if (!result.ok) {
        setError(result.message);
      } else {
        setShowReason(false);
        setReason("");
        setJustResolved("missed");
      }
    });
  }

  function submitReschedule() {
    setError(null);
    startTransition(async () => {
      const result = await rescheduleCommitmentAction(
        commitment.id,
        rescheduleDate,
        rescheduleReason.trim() || null,
      );
      if (!result.ok) {
        setError(result.message);
      } else {
        setShowReschedule(false);
        setRescheduleReason("");
      }
    });
  }

  function park() {
    setError(null);
    startTransition(async () => {
      const result = await parkCommitmentAction(commitment.id);
      if (!result.ok) setError(result.message);
      else setJustResolved("parked");
    });
  }

  function submitUnpark() {
    setError(null);
    startTransition(async () => {
      const result = await unparkCommitmentAction(commitment.id, unparkDate);
      if (!result.ok) setError(result.message);
      else setShowUnpark(false);
    });
  }

  function stopRepeating() {
    setError(null);
    startTransition(async () => {
      const result = await stopRepeatingAction(commitment.id);
      if (!result.ok) setError(result.message);
    });
  }

  function reassignTo(newOwnerId: string) {
    setError(null);
    setPickingOwner(false);
    startTransition(async () => {
      const result = await reassignCommitmentAction(commitment.id, newOwnerId);
      if (!result.ok) setError(result.message);
    });
  }

  const canDelete =
    !readOnly && (isAdmin || (commitment.owner_id === currentUserId && isOpen));

  const canEditDescription =
    !readOnly && (isAdmin || commitment.owner_id === currentUserId);

  // No confirmation box: the delete happens, and the undo chip brings
  // it back for 30 seconds. Delete is soft (deleted_at), so undo is a
  // real undo. The chip is the drawer's, not this row's, because the
  // row leaves the list on the refresh that follows.
  function runDelete() {
    setError(null);
    startTransition(async () => {
      const result = await deleteCommitmentAction(commitment.id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      workDrawer?.showUndo("Commitment deleted", () => {
        void undeleteCommitmentAction(commitment.id);
      });
    });
  }

  function commitDescription() {
    if (pending) return;
    const next = descriptionDraft.trim();
    if (!next) {
      cancelDescriptionEdit();
      return;
    }
    if (next === commitment.description) {
      setEditingDescription(false);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await updateCommitmentDescriptionAction(
        commitment.id,
        next,
      );
      if (!result.ok) {
        setError(result.message);
      } else {
        setEditingDescription(false);
      }
    });
  }

  function cancelDescriptionEdit() {
    setDescriptionDraft(commitment.description);
    setEditingDescription(false);
  }

  function onCircleClick() {
    if (!canResolve) return;
    setShowActionMenu((prev) => !prev);
  }

  function menuChoose(
    action:
      | "kept"
      | "kept_on_time_admin"
      | "missed"
      | "reschedule"
      | "park"
      | "stop_repeating"
      | "unpark"
      | "reopen",
  ) {
    setShowActionMenu(false);
    setError(null);
    if (action === "kept") {
      // Overdue + non-admin: show the late-reason strip with Skip.
      // Admins skip the prompt entirely; on-time keeps never prompt.
      if (isOverdue && !isAdmin) {
        setShowLateReason(true);
      } else {
        markKept(null);
      }
    } else if (action === "kept_on_time_admin") {
      // Admin-only override on past-due rows — records the resolution
      // as kept_on_time even though today > due_date. Use case: the
      // work was actually completed on time but never marked.
      markKept(null, "on_time");
    } else if (action === "missed") {
      // Admins bypass the reason strip — mark immediately.
      if (isAdmin) {
        setError(null);
        startTransition(async () => {
          const result = await markMissedAction(commitment.id, null);
          if (!result.ok) setError(result.message);
          else setJustResolved("missed");
        });
      } else {
        setShowReason(true);
      }
    } else if (action === "reschedule") {
      setRescheduleDate(commitment.due_date);
      setShowReschedule(true);
    } else if (action === "park") {
      park();
    } else if (action === "stop_repeating") {
      stopRepeating();
    } else if (action === "unpark") {
      setUnparkDate(todayIso);
      setShowUnpark(true);
    } else if (action === "reopen") {
      if (isKept) unmarkKept();
      else if (isMissed) unmarkMissed();
    }
  }

  const isActive = isOpen;
  const rowClasses = [styles.row];
  if (inDrawer || compact) rowClasses.push(styles.rowCompact);
  if (isParked || !isActive) rowClasses.push(styles.rowResolved);
  if (hidePriority) rowClasses.push(styles.rowNoPriority);

  return (
    <li
      className={rowClasses.join(" ")}
      data-testid="commitment-row"
      data-commitment-id={commitment.id}
    >
      <button
        type="button"
        className={buildCircleClass(
          isKeptOnTime,
          isKeptLate,
          isMissed,
          isOverdue,
        )}
        {...actionMenu.triggerProps}
        onClick={onCircleClick}
        disabled={pending || !canResolve || isClosedWithIssue}
        data-state={
          isKeptOnTime
            ? "kept_on_time"
            : isKeptLate
              ? "kept_late"
              : isMissed
                ? "missed"
                : isClosedWithIssue
                  ? "closed_with_issue"
                  : isParked
                    ? "parked"
                    : "open"
        }
        title={
          isKeptOnTime
            ? "Kept on time - open actions"
            : isKeptLate
              ? "Kept, late - open actions"
              : isMissed
                ? "Missed - open actions"
                : isClosedWithIssue
                  ? "Closed with the issue"
                  : isParked
                    ? "Parked - open actions"
                    : isOverdue
                      ? "Overdue - open actions"
                      : "Open actions"
        }
        aria-label={
          isClosedWithIssue ? "Closed with the issue" : "Open actions"
        }
        aria-pressed={isKept || isMissed}
      >
        <span
          className={styles.checkmark}
          aria-hidden
          style={
            isKept || isMissed ? undefined : { color: "var(--text-muted)" }
          }
        >
          {isMissed ? "✕" : isClosedWithIssue ? "-" : "✓"}
        </span>
        {isKeptLate ? (
          <span
            aria-hidden
            title="Kept, late"
            style={{
              position: "absolute",
              bottom: -2,
              right: -2,
              fontSize: 10,
              lineHeight: 1,
              background: "var(--aims-white)",
              borderRadius: "var(--radius-round)", // brand-exempt: status dot overlay
              padding: "1px 2px",
            }}
          >
            🕒
          </span>
        ) : null}
      </button>

      {canDelete ? (
        <button
          type="button"
          className={styles.deleteRowButton}
          onClick={runDelete}
          disabled={pending}
          aria-label="Delete this commitment"
          title="Delete this commitment"
        >
          <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden>
            <path
              d="M4 5 h8 v8 a1 1 0 0 1 -1 1 h-6 a1 1 0 0 1 -1 -1 z M6.5 5 V3.5 a1 1 0 0 1 1 -1 h1 a1 1 0 0 1 1 1 V5 M3 5 h10"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ) : (
        <span aria-hidden />
      )}

      <div style={{ display: "flex", justifyContent: "center" }}>
        <ClarityChip
          state={clarityState(commitment)}
          onClick={
            canResolve && !inDrawer
              ? () => setShowClarity((prev) => !prev)
              : undefined
          }
        />
      </div>

      <div>
        {editingDescription ? (
          <textarea
            className={styles.descriptionInput}
            value={descriptionDraft}
            onChange={(e) => setDescriptionDraft(e.target.value)}
            rows={3}
            autoFocus
            disabled={pending}
            onBlur={commitDescription}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                cancelDescriptionEdit();
              }
            }}
          />
        ) : (
          <p className={styles.rowDescription}>
            {workDrawer ? (
              // Opens the drawer, where it is edited. Previous and next
              // there step through the rows around this one.
              <button
                type="button"
                className={styles.descriptionOpen}
                onClick={(e) =>
                  workDrawer.openCommitment(commitment.id, e.currentTarget)
                }
                title="Open"
              >
                {commitment.description}
              </button>
            ) : canEditDescription ? (
              <button
                type="button"
                className={styles.descriptionEditable}
                onClick={() => setEditingDescription(true)}
                title="Click to edit"
              >
                {commitment.description}
              </button>
            ) : (
              commitment.description
            )}
            {/* For whoever can reword it (0250). */}
            {commitment.needs_rewording && canEditDescription ? (
              <NeedsRewordingTag />
            ) : null}
            <span className={styles.chipRow}>
              {companyLabel ? (
                <span
                  className={styles.fromMeetingChip}
                  title={`Commitment on ${companyLabel}`}
                >
                  {companyLabel}
                </span>
              ) : null}
              {isOngoing ? (
                canResolve ? (
                  <button
                    type="button"
                    className={styles.fromMeetingChip}
                    onClick={stopRepeating}
                    disabled={pending}
                    title="Repeats weekly - click to stop repeating"
                    style={{ cursor: "pointer" }}
                  >
                    Ongoing (weekly) - click to stop
                  </button>
                ) : (
                  <span
                    className={styles.fromMeetingChip}
                    title="Repeats weekly - resolving rolls the due date forward"
                  >
                    Ongoing (weekly)
                  </span>
                )
              ) : null}
              {commitment.source_meeting_id ? (
                isAdmin ? (
                  <Link
                    href={`/leadership/meetings/${commitment.source_meeting_id}`}
                    className={styles.fromMeetingChip}
                    title="From a meeting transcript - click to view analysis"
                  >
                    From meeting
                  </Link>
                ) : (
                  <span
                    className={styles.fromMeetingChip}
                    title="Created from a meeting transcript"
                  >
                    From meeting
                  </span>
                )
              ) : null}
            </span>
          </p>
        )}
        {commitment.missed_reason ? (
          <p className={styles.reasonNote}>
            Reason: {commitment.missed_reason}
          </p>
        ) : null}
        {justResolved ? (
          <span
            className={
              justResolved === "kept_on_time" || justResolved === "kept_late"
                ? styles.justResolvedKept
                : justResolved === "missed"
                  ? styles.justResolvedMissed
                  : styles.justResolvedInProgress
            }
            role="status"
            aria-live="polite"
          >
            {justResolved === "kept_on_time"
              ? "Marked kept"
              : justResolved === "kept_late"
                ? "Marked kept (late)"
                : justResolved === "missed"
                  ? "Marked missed"
                  : "Parked"}
            {justResolved !== "parked" ? (
              <button
                type="button"
                className={styles.undoLink}
                onClick={justResolved === "missed" ? unmarkMissed : unmarkKept}
                disabled={pending}
              >
                Undo
              </button>
            ) : null}
          </span>
        ) : null}
        {error ? (
          <p
            role="alert"
            className={styles.reasonNote}
            style={{ color: "var(--aims-danger)" }}
          >
            {error}
          </p>
        ) : null}
      </div>

      <OwnerCell
        commitment={commitment}
        roster={roster}
        canReassign={canReassign}
        currentUserId={currentUserId}
        isAdmin={isAdmin}
        readOnly={readOnly}
        pickingOwner={pickingOwner}
        setPickingOwner={setPickingOwner}
        reassignTo={reassignTo}
        pending={pending}
        withAvatar={inDrawer || compact}
      />

      {hidePriority ? (
        <span aria-hidden className={styles.priorityHidden} />
      ) : commitment.issue ? (
        /* AN ISSUE COMMITMENT HAS NO PRIORITY. An issue is not a
           priority and is not attached to one, so the link chip's
           usual behaviour — label itself with whatever the
           commitment is linked to — put the issue's title under a
           header that reads PRIORITY, claiming something untrue.
           
           The From issue pill lives here instead of under the
           description, which is both more honest and what fixes the
           alignment: a pill below the textbox stretched the
           commitment cell and pushed it out of line with the rest of
           the row.
           
           No picker for these rows. Moving a commitment off its
           issue is an action that belongs in the issue's own
           context, not in a column claiming to be about priorities. */
        workDrawer?.hasIssue(commitment.issue.id) ? (
          <button
            type="button"
            className={styles.fromIssuePill}
            onClick={() => workDrawer.openIssue(commitment.issue!.id)}
            title={`From the issue "${commitment.issue.title}". Click to open it.`}
          >
            From issue
          </button>
        ) : (
          <Link
            href={`/issues?issue=${commitment.issue.id}`}
            className={styles.fromIssuePill}
            title={`From the issue "${commitment.issue.title}". Click to open it.`}
          >
            From issue
          </Link>
        )
      ) : (
        <CommitmentLinkChip
          commitment={commitment}
          priorityOptions={priorityOptions}
          functionalAreaOptions={functionalAreaOptions}
          canEdit={canLink}
        />
      )}

      {(() => {
        const dueAssigned = commitment.clarity_timeline === false;
        const assignedTitle = commitment.due_date_defaulted
          ? BY_NEXT_MEETING_TITLE
          : dueAssigned
            ? "No deadline was agreed in the meeting - this date is a placeholder. Reschedule to lock in a real one."
            : undefined;

        if (isParked) {
          return (
            <span
              className={styles.rowDue}
              title="Parked - no scheduled date"
              style={{ color: "var(--text-muted)" }}
            >
              Parked
            </span>
          );
        }

        if (isActive && canResolve) {
          const classes = [styles.rowDueButton];
          if (isOverdue) classes.push(styles.rowDueOverdue);
          if (dueAssigned) classes.push(styles.rowDueAssigned);
          return (
            <button
              type="button"
              className={classes.join(" ")}
              onClick={() => {
                setRescheduleDate(commitment.due_date);
                setShowReschedule((prev) => !prev);
              }}
              disabled={pending}
              aria-label={assignedTitle ?? "Reschedule"}
              title={assignedTitle}
            >
              {isOverdue ? (
                <span className={styles.rowDueDot} aria-hidden />
              ) : dueAssigned ? (
                <span className={styles.rowDueAssignedDot} aria-hidden />
              ) : null}
              {dueLabel(commitment)}
            </button>
          );
        }

        const classes = [styles.rowDue];
        if (isOverdue) classes.push(styles.rowDueOverdue);
        if (dueAssigned) classes.push(styles.rowDueAssigned);
        return (
          <span className={classes.join(" ")} title={assignedTitle}>
            {isOverdue ? (
              <span className={styles.rowDueDot} aria-hidden />
            ) : dueAssigned ? (
              <span className={styles.rowDueAssignedDot} aria-hidden />
            ) : null}
            {dueLabel(commitment)}
          </span>
        );
      })()}

      <CommitmentResolutionChip commitment={commitment} />

      {/* Missed reason strip: only shown for non-admin owners. Admin
          missed clicks bypass the strip entirely (see menuChoose). */}
      {showReason && isOverdue ? (
        <div className={styles.resolveStrip}>
          <label
            htmlFor={`reason-${commitment.id}`}
            className={styles.stripLabel}
          >
            What did you learn?
          </label>
          <textarea
            id={`reason-${commitment.id}`}
            className={styles.stripTextarea}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            disabled={pending}
            placeholder="What's a lesson that we can carry forward?"
            autoFocus
          />
          <div className={styles.stripSubmitRow}>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() => {
                setShowReason(false);
                setReason("");
              }}
              disabled={pending}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={submitMissed}
              disabled={pending || !reason.trim()}
            >
              {pending ? "Saving…" : "Mark missed"}
            </button>
          </div>
        </div>
      ) : null}

      {/* Late-keep reason strip: reason optional, ghost Skip button.
          Owners see this when they keep an overdue commitment; admins
          skip the prompt entirely and mark kept in one click. */}
      {showLateReason && isOverdue ? (
        <div className={styles.resolveStrip}>
          <label
            htmlFor={`late-reason-${commitment.id}`}
            className={styles.stripLabel}
          >
            What slowed it down? (optional)
          </label>
          <textarea
            id={`late-reason-${commitment.id}`}
            className={styles.stripTextarea}
            value={lateReason}
            onChange={(e) => setLateReason(e.target.value)}
            rows={2}
            disabled={pending}
            placeholder="Anything worth remembering - or leave blank and skip."
            autoFocus
          />
          <div className={styles.stripSubmitRow}>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() => markKept(null)}
              disabled={pending}
            >
              Skip
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => markKept(lateReason.trim() || null)}
              disabled={pending}
            >
              {pending ? "Saving…" : "Mark kept (late)"}
            </button>
          </div>
        </div>
      ) : null}

      {showReschedule && isActive ? (
        <div className={styles.resolveStrip}>
          <label
            htmlFor={`reschedule-date-${commitment.id}`}
            className={styles.stripLabel}
          >
            Move to
          </label>
          <input
            id={`reschedule-date-${commitment.id}`}
            type="date"
            className={styles.stripInput}
            value={rescheduleDate}
            onChange={(e) => setRescheduleDate(e.target.value)}
            disabled={pending}
          />
          {!isAdmin ? (
            <>
              <label
                htmlFor={`reschedule-reason-${commitment.id}`}
                className={styles.stripLabel}
              >
                Reason
              </label>
              <textarea
                id={`reschedule-reason-${commitment.id}`}
                className={styles.stripTextarea}
                value={rescheduleReason}
                onChange={(e) => setRescheduleReason(e.target.value)}
                rows={2}
                disabled={pending}
                placeholder="Enter a reason for moving the due date"
              />
            </>
          ) : null}
          <div className={styles.stripSubmitRow}>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() => {
                setShowReschedule(false);
                setRescheduleDate(commitment.due_date);
                setRescheduleReason("");
              }}
              disabled={pending}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={submitReschedule}
              disabled={
                pending ||
                (!isAdmin && !rescheduleReason.trim()) ||
                !rescheduleDate ||
                rescheduleDate === commitment.due_date
              }
            >
              {pending ? "Saving…" : "Reschedule"}
            </button>
          </div>
        </div>
      ) : null}

      {showUnpark && isParked ? (
        <div className={styles.resolveStrip}>
          <label
            htmlFor={`unpark-date-${commitment.id}`}
            className={styles.stripLabel}
          >
            Bring back with due date
          </label>
          <input
            id={`unpark-date-${commitment.id}`}
            type="date"
            className={styles.stripInput}
            value={unparkDate}
            onChange={(e) => setUnparkDate(e.target.value)}
            disabled={pending}
          />
          <div className={styles.stripSubmitRow}>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() => setShowUnpark(false)}
              disabled={pending}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={submitUnpark}
              disabled={pending || !unparkDate}
            >
              {pending ? "Saving…" : "Bring back"}
            </button>
          </div>
        </div>
      ) : null}

      {/* PORTALLED, so it is not a child of this row. Everything else
          in this component is a grid item placed by position, and the
          editor used to be one too — inline, roughly doubling the
          card's height on a phone. See ClarityDrawer. */}
      {canResolve ? (
        <ClarityDrawer
          commitment={commitment}
          open={showClarity}
          onClose={() => setShowClarity(false)}
          onSaved={() => setShowClarity(false)}
        />
      ) : null}

      {/* LAST, and that placement is load-bearing. This is
          `position: absolute`, anchored to `.row`, so where it sits
          in the DOM changes nothing visually — but it IS a direct
          child of the row, and several rules address these children
          BY POSITION: `.rowNoPriority > :nth-child(6)` hides the
          priority slot, and the mobile breakpoint maps
          `.row > :nth-child(1..8)` onto grid areas. Rendered second,
          it shifted every later child by one whenever the menu was
          open, which hid the OWNER instead of the priority
          placeholder and remapped the entire mobile layout. */}
      {showActionMenu ? (
        <div
          {...actionMenu.menuProps}
          className={styles.resolveMenu}
          aria-label="Commitment actions"
        >
          {isParked ? (
            <button
              type="button"
              className={styles.resolveMenuItem}
              role="menuitem"
              onClick={() => menuChoose("unpark")}
            >
              <span aria-hidden>↻</span> Bring back
            </button>
          ) : isActive ? (
            <>
              {/* Resolve menu: Mark kept (or late), Reschedule, Park.
                  No Missed — if the work got done, Kept (late); if it
                  didn't happen this week, Reschedule (new intent) or
                  Park (set aside). Missed still exists as a state —
                  it's reached by the ongoing weekly-rollover flow and
                  by admin tooling, not by an owner clicking a menu
                  item. Stop repeating lives on the Ongoing (weekly)
                  chip. */}
              {/* On overdue rows, admins see BOTH kept-on-time and
                  kept-late as separate options. Non-admins only see
                  kept-late — the honest signal for their own row. */}
              {isOverdue && isAdmin ? (
                <button
                  type="button"
                  className={styles.resolveMenuItemKept}
                  role="menuitem"
                  onClick={() => menuChoose("kept_on_time_admin")}
                  title="Record as kept on time even though the due date has passed"
                >
                  <span aria-hidden>✓</span> Mark kept (on time)
                </button>
              ) : null}
              <button
                type="button"
                className={styles.resolveMenuItemKept}
                role="menuitem"
                onClick={() => menuChoose("kept")}
              >
                <span aria-hidden>✓</span>{" "}
                {isOverdue ? "Mark kept (late)" : "Mark kept"}
              </button>
              <button
                type="button"
                className={styles.resolveMenuItem}
                role="menuitem"
                onClick={() => menuChoose("reschedule")}
              >
                <span aria-hidden>→</span> Reschedule
              </button>
              <button
                type="button"
                className={styles.resolveMenuItem}
                role="menuitem"
                onClick={() => menuChoose("park")}
              >
                <span aria-hidden>⏸</span> Park
              </button>
            </>
          ) : (
            <button
              type="button"
              className={styles.resolveMenuItem}
              role="menuitem"
              onClick={() => menuChoose("reopen")}
            >
              <span aria-hidden>↺</span> Reopen
            </button>
          )}
        </div>
      ) : null}
    </li>
  );
}

function buildCircleClass(
  isKeptOnTime: boolean,
  isKeptLate: boolean,
  isMissed: boolean,
  isOverdue: boolean,
): string {
  const parts = [styles.resolveCircle];
  if (isKeptOnTime || isKeptLate) parts.push(styles.resolveCircleChecked);
  if (isMissed) parts.push(styles.resolveCircleClosed);
  if (isOverdue) parts.push(styles.resolveCircleOverdue);
  return parts.join(" ");
}

// Owner cell — plain reassign picker only. Clicking an owner name
// used to open a right-side PersonQuickViewDrawer with stats +
// Coach jump + reassign UI, but that's more ceremony than the
// gesture warrants (and drift from /issues, which just opens a
// dropdown). Match /issues: click name → dropdown → pick →
// reassignCommitmentAction fires and the row rerenders.
function OwnerCell({
  commitment,
  roster,
  canReassign,
  currentUserId,
  isAdmin,
  readOnly,
  pickingOwner,
  setPickingOwner,
  reassignTo,
  pending,
  withAvatar = false,
}: {
  commitment: CommitmentWithMeta;
  roster: Array<Pick<Profile, "id" | "full_name">>;
  canReassign: boolean;
  currentUserId: string;
  isAdmin: boolean;
  readOnly: boolean;
  pickingOwner: boolean;
  setPickingOwner: (b: boolean) => void;
  reassignTo: (id: string) => void;
  pending: boolean;
  // The stacked rows (the drawer, an action plan on /plan) show the
  // owner's initials before the name: the navy tiles (2026-12-05).
  withAvatar?: boolean;
}) {
  const avatar = withAvatar ? (
    <OwnerAvatar name={commitment.owner?.full_name} size="xs" />
  ) : null;
  const canClaim =
    commitment.owner_id === null && !isAdmin && !canReassign && !readOnly;
  const pickerRoster = useMemo(
    () => (canReassign ? roster : roster.filter((p) => p.id === currentUserId)),
    [canReassign, roster, currentUserId],
  );

  if (pickingOwner && (canReassign || canClaim)) {
    return (
      <span className={styles.rowOwner}>
        <OwnerPicker
          roster={pickerRoster}
          currentOwnerId={commitment.owner_id}
          onSelect={reassignTo}
          disabled={pending}
        />
      </span>
    );
  }

  if (commitment.owner_id === null) {
    if (canReassign || canClaim) {
      return (
        <button
          type="button"
          className={`${styles.rowOwnerButton} ${styles.rowOwnerUnassigned}`}
          onClick={() => setPickingOwner(true)}
          disabled={pending}
          aria-label={canClaim ? "Claim this commitment" : "Assign owner"}
        >
          Unassigned
        </button>
      );
    }
    return <span className={styles.rowOwnerUnassignedChip}>Unassigned</span>;
  }

  // No "via" mark anywhere (Jason, 2026-10-14): what an outside
  // assistant adds is the person's own and reads like anything else.
  // The database still records which assistant added it (0278).
  if (canReassign) {
    return (
      <button
        type="button"
        className={styles.rowOwnerButton}
        onClick={() => setPickingOwner(true)}
        disabled={pending}
        aria-label={`Reassign owner from ${commitment.owner?.full_name ?? "owner"}`}
      >
        {avatar}
        {commitment.owner?.full_name ?? "-"}
      </button>
    );
  }

  return (
    <span className={styles.rowOwner}>
      {avatar}
      {commitment.owner?.full_name ?? "-"}
    </span>
  );
}
