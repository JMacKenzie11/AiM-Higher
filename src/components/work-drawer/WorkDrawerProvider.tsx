"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { Drawer, DrawerChips } from "@/components/ui/Drawer";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { NotesEditorLazy as NotesEditor } from "@/components/notes/NotesEditorLazy";
import { NotesView } from "@/components/notes/NotesView";
import { CommitmentResolutionChip } from "@/components/plan/CommitmentResolutionChip";
import { CommitmentRow } from "@/app/(app)/commitments/CommitmentRow";
import {
  changeCommitmentLinkAction,
  type LinkTarget,
  createCommitmentAction,
  reassignCommitmentAction,
  rescheduleCommitmentAction,
  saveCommitmentNotesAction,
  updateCommitmentDescriptionAction,
} from "@/lib/commitments/actions";
import {
  createIssueFromDrawerAction,
  deleteIssueAction,
  saveIssueAction,
} from "@/lib/issues/actions";
import { splitThread } from "@/lib/issues/thread";
import { cleanNotes, type NotesDoc } from "@/lib/notes/clean";
import { dueLabel } from "@/lib/commitments/due-label";
import type { CommitmentWithMeta } from "@/lib/commitments/service";
import type { IssueWithCommitments } from "@/lib/issues/service";
import {
  WorkDrawerContext,
  type CommitmentContext,
  type IssueContext,
  type NewCommitmentContext,
  type NewPlanItem,
  type PlanDrawerData,
  type PlanItemRef,
  type PriorityOption,
  type WorkDrawerApi,
  planItemHref,
} from "./context";
import { findPlanItem, planItemLabel, PlanItemPanel, NewPlanItemPanel, planChips } from "./PlanPanels";
import styles from "./work-drawer.module.css";
import { priorityGroups } from "@/lib/commitments/linkable-priorities";
import { commitmentChips, issueChips, ownerLabel } from "@/lib/work/drawer-chips";

// THE WORK DRAWER. See context.ts for how rows feed it.
//
// ONE DRAWER, NEVER TWO. It shows one thing at a time: an issue, a
// new issue, a commitment, a new commitment (the add-panel switch), or
// a focus area, goal or priority and their adds (PlanPanels, from
// /plan and the meeting's Strategy step, 2026-12-05). Opening a
// commitment from inside an issue or a priority swaps the content and
// leaves a back arrow to it; previous and next swap it again. Nothing ever opens a second drawer
// over this one, which is also why a commitment row inside it keeps
// its clarity dot but does not open the clarity editor (`inDrawer`).
//
// SAVE IS A BUTTON. Edits wait for it (Jason, 2026-10-16). Leaving
// with unsaved edits, by closing, stepping, going back or opening a
// commitment, asks first: Save, Discard, or Escape to keep editing.
//
// Mounted once, in the app layout, so it outlives a page change. That
// is what lets an issue's delete wait out its undo chip after the
// person has moved on.

// `back` is the view a commitment, plan item or new item was opened
// from inside the drawer: the issue or the priority whose list it was
// on. It gives the "Back to ..." at the top, and nothing else.
type View =
  | { kind: "issue"; id: string }
  | { kind: "newIssue"; ctx: IssueContext }
  | { kind: "newCommitment"; ctx: NewCommitmentContext; back: View | null }
  | { kind: "commitment"; id: string; order: string[]; back: View | null }
  | { kind: "plan"; ref: PlanItemRef; back: View | null }
  | { kind: "newPlan"; item: NewPlanItem; back: View | null };

type Guard = { dirty: () => boolean; save: () => Promise<boolean> };

const UNDO_MS = 30000;

// Whether the person signed in may name someone else as a new
// commitment's owner. Anyone in a company may (Jason, 2026-10-20;
// RLS 0293), and an admin for it always could. Set once by the app
// layout: a person with a company of their own. A portfolio admin has
// none, so it adds its own unless it is switched on as the company's
// admin, which `isAdmin` says.
const AssignsOthersContext = createContext(false);

export function useCanPickOwner(isAdmin: boolean): boolean {
  return useContext(AssignsOthersContext) || isAdmin;
}

export function WorkDrawerProvider({ children, assignsOthers = false }: { children: ReactNode; assignsOthers?: boolean }) {
  const router = useRouter();
  const commitments = useRef(new Map<string, { c: CommitmentWithMeta; ctx: CommitmentContext }>());
  const issues = useRef(new Map<string, { issue: IssueWithCommitments; ctx: IssueContext }>());
  const plan = useRef<PlanDrawerData | null>(null);
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  viewRef.current = view;
  const [, setVersion] = useState(0);
  const guard = useRef<Guard | null>(null);
  const [asking, setAsking] = useState<View | "close" | null>(null);
  const [savingOnLeave, setSavingOnLeave] = useState(false);

  // ---- The registry ----
  const isShown = (id: string) => {
    const v = viewRef.current;
    if (!v) return false;
    if (v.kind === "commitment") return v.id === id || (v.back?.kind === "issue" && v.back.id === id);
    return v.kind === "issue" && v.id === id;
  };

  const registerCommitment = useCallback((c: CommitmentWithMeta, ctx: CommitmentContext) => {
    const prev = commitments.current.get(c.id);
    commitments.current.set(c.id, { c, ctx });
    if (prev?.c !== c && isShown(c.id)) setVersion((n) => n + 1);
  }, []);

  const registerIssue = useCallback((issue: IssueWithCommitments, ctx: IssueContext) => {
    const prev = issues.current.get(issue.id);
    issues.current.set(issue.id, { issue, ctx });
    // Its commitments come with it. On /issues they are not on the page
    // until the drawer lists them, so this is where they are fresh.
    for (const c of issue.commitments) {
      commitments.current.set(c.id, { c, ctx: commitmentCtxFromIssue(c, ctx) });
    }
    if (prev?.issue !== issue && (isShown(issue.id) || issue.commitments.some((c) => isShown(c.id)))) {
      setVersion((n) => n + 1);
    }
  }, []);

  // The plan comes whole, every render of PlanView. A plan item open in
  // the drawer, or a commitment opened from one, shows the fresh copy.
  const registerPlan = useCallback((next: PlanDrawerData) => {
    const prev = plan.current;
    plan.current = next;
    const v = viewRef.current;
    const showsPlan =
      v?.kind === "plan" || v?.kind === "newPlan" || (v && "back" in v && v.back?.kind === "plan");
    if (prev !== next && showsPlan) setVersion((n) => n + 1);
  }, []);

  // ---- Moving between views, through the unsaved-changes question ----
  const go = useCallback((next: View | "close") => {
    if (guard.current?.dirty()) {
      setAsking(next);
      return;
    }
    guard.current = null;
    setView(next === "close" ? null : next);
  }, []);

  const openCommitment = useCallback(
    (id: string, from: HTMLElement | null) => {
      const scope =
        (from?.closest("[data-drawer]") as HTMLElement | null) ??
        document.getElementById("content") ??
        document.body;
      const order: string[] = [];
      scope.querySelectorAll<HTMLElement>("[data-commitment-id]").forEach((el) => {
        const cid = el.dataset.commitmentId;
        // Only rows on screen: a collapsed prior week is not "the list".
        if (cid && !order.includes(cid) && el.offsetParent !== null) order.push(cid);
      });
      if (!order.includes(id)) order.push(id);
      // Opened from a list inside the drawer: an issue's commitments or
      // a priority's action plan. Back returns to it.
      const v = viewRef.current;
      const back =
        from?.closest("[data-drawer]") && (v?.kind === "issue" || v?.kind === "plan") ? v : null;
      go({ kind: "commitment", id, order, back });
    },
    [go]
  );

  const openIssue = useCallback((id: string) => go({ kind: "issue", id }), [go]);
  const openNewIssue = useCallback((ctx: IssueContext) => go({ kind: "newIssue", ctx }), [go]);
  // From a priority's drawer, a new commitment keeps the way back to it.
  const backFromPlan = () => {
    const v = viewRef.current;
    return v?.kind === "plan" ? v : null;
  };
  const openNewCommitment = useCallback(
    (ctx: NewCommitmentContext) => go({ kind: "newCommitment", ctx, back: backFromPlan() }),
    [go]
  );
  const openPlanItem = useCallback((ref: PlanItemRef) => go({ kind: "plan", ref, back: null }), [go]);
  const openNewPlanItem = useCallback((item: NewPlanItem) => go({ kind: "newPlan", item, back: null }), [go]);

  // ---- Undo chips ----
  //
  // One chip at a time. An issue's delete is a real delete (its
  // commitments lose their link, 0143), so it WAITS for its chip:
  // hidden now, deleted when the chip goes, cancelled by Undo. Closing
  // the tab inside the 30 seconds leaves the issue where it was.
  //
  // A NEW CHIP SENDS ANY DELETE STILL WAITING, at once. Its own chip
  // has just been replaced, so its Undo is gone; leaving the delete to
  // fire later would be a delete with no way back that nobody can see
  // coming (Vercel review on #470).
  const [undo, setUndo] = useState<{ key: number; label: string; run: () => void } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeletes = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => void }>());
  const [hiddenIssues, setHiddenIssues] = useState<Set<string>>(new Set());

  const showUndo = useCallback((label: string, run: () => void) => {
    for (const [, pending] of pendingDeletes.current) {
      clearTimeout(pending.timer);
      pending.send();
    }
    pendingDeletes.current.clear();
    if (undoTimer.current) clearTimeout(undoTimer.current);
    const key = Date.now();
    setUndo({ key, label, run });
    undoTimer.current = setTimeout(() => setUndo((u) => (u?.key === key ? null : u)), UNDO_MS);
  }, []);

  const deleteIssueWithUndo = useCallback(
    (id: string) => {
      setHiddenIssues((s) => new Set(s).add(id));
      const unhide = () =>
        setHiddenIssues((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        });
      const send = async () => {
        const result = await deleteIssueAction(id);
        if (!result.ok) {
          unhide();
          showUndo(result.message, () => {});
        } else {
          router.refresh();
        }
      };
      // The chip first, so it sends whatever was waiting before this
      // delete starts waiting itself.
      showUndo("Issue deleted", () => {
        const pending = pendingDeletes.current.get(id);
        if (pending) clearTimeout(pending.timer);
        pendingDeletes.current.delete(id);
        unhide();
      });
      const timer = setTimeout(() => {
        pendingDeletes.current.delete(id);
        void send();
      }, UNDO_MS);
      pendingDeletes.current.set(id, { timer, send: () => void send() });
    },
    [router, showUndo]
  );

  const api = useMemo<WorkDrawerApi>(
    () => ({
      registerCommitment,
      registerIssue,
      registerPlan,
      hasPlanItem: (ref) => (plan.current ? findPlanItem(plan.current, ref) !== null : false),
      openPlanItem,
      openNewPlanItem,
      hasIssue: (id) => issues.current.has(id),
      hasCommitment: (id) => commitments.current.has(id),
      openCommitment,
      openIssue,
      openNewIssue,
      openNewCommitment,
      isIssueHidden: (id) => hiddenIssues.has(id),
      deleteIssueWithUndo,
      showUndo,
    }),
    [registerCommitment, registerIssue, registerPlan, openPlanItem, openNewPlanItem, openCommitment, openIssue, openNewIssue, openNewCommitment, hiddenIssues, deleteIssueWithUndo, showUndo]
  );

  // "Back to ..." for a view opened from inside the drawer.
  const backLabel = (b: View): string => {
    if (b.kind === "issue") return "Back to the issue";
    if (b.kind === "plan") return `Back to the ${planItemLabel(b.ref.kind).toLowerCase()}`;
    return "Back";
  };
  const backButton = (b: View | null) =>
    b ? (
      <button type="button" className={styles.back} onClick={() => go(b)}>
        <span aria-hidden>←</span> {backLabel(b)}
      </button>
    ) : null;
  // A plan item opened from inside another (a goal's priority, a
  // priority's goal): back goes to the one it was opened from.
  const openPlanFrom = (from: View) => (ref: PlanItemRef) => go({ kind: "plan", ref, back: from });
  const canOpenPriority = (id: string) =>
    plan.current !== null && findPlanItem(plan.current, { kind: "priority", id }) !== null;

  // ---- What the drawer shows ----
  let title = "";
  // The header's label and facts (Jason, 2026-11-29): an issue or a
  // commitment shows its own words as the title, "Issue" or
  // "Commitment" above it, and chips for what matters first.
  let eyebrow: string | undefined;
  let meta: ReactNode = null;
  let body: ReactNode = null;
  if (view?.kind === "issue") {
    const entry = issues.current.get(view.id);
    title = entry?.issue.title ?? "Issue";
    eyebrow = entry ? "Issue" : undefined;
    meta = entry ? <DrawerChips chips={issueChips(entry.issue)} /> : null;
    body = entry ? (
      <IssuePanel key={view.id} issue={entry.issue} ctx={entry.ctx} guard={guard} />
    ) : (
      <p className={styles.muted}>Loading…</p>
    );
  } else if (view?.kind === "newIssue") {
    title = "New issue";
    body = (
      <NewIssuePanel
        guard={guard}
        onCreated={(issue) => {
          issues.current.set(issue.id, { issue: { ...issue, commitments: [] }, ctx: view.ctx });
          guard.current = null;
          setView({ kind: "issue", id: issue.id });
          router.refresh();
        }}
      />
    );
  } else if (view?.kind === "newCommitment") {
    title = "New commitment";
    body = (
      <>
        {backButton(view.back)}
        <NewCommitmentPanel
          key={JSON.stringify(view.ctx.fixedPriorityId ?? "")}
          ctx={view.ctx}
          guard={guard}
          onAdded={() => router.refresh()}
        />
      </>
    );
  } else if (view?.kind === "plan") {
    const found = plan.current ? findPlanItem(plan.current, view.ref) : null;
    title = found?.item.title ?? planItemLabel(view.ref.kind);
    eyebrow = planItemLabel(view.ref.kind);
    meta = found && plan.current ? <DrawerChips chips={planChips(found, plan.current)} /> : null;
    body = (
      <>
        {backButton(view.back)}
        {found && plan.current ? (
          <PlanItemPanel
            key={`${view.ref.kind}:${view.ref.id}`}
            found={found}
            plan={plan.current}
            guard={guard}
            onOpenItem={openPlanFrom(view)}
            onAddItem={(item) => go({ kind: "newPlan", item, back: view })}
            onAddCommitment={(ctx) => go({ kind: "newCommitment", ctx, back: view })}
            onGone={() => {
              guard.current = null;
              setView(view.back);
              router.refresh();
            }}
          />
        ) : (
          <p className={styles.muted}>
            This isn&rsquo;t on the plan for this quarter. It may have been archived, or it sits in another quarter.
          </p>
        )}
      </>
    );
  } else if (view?.kind === "newPlan") {
    const what = planItemLabel(view.item.what);
    title = view.item.what === "priority" ? "New quarterly priority" : `New ${what.toLowerCase()}`;
    body = (
      <>
        {backButton(view.back)}
        {plan.current ? (
          <NewPlanItemPanel
            key={`${view.item.what}:${view.item.parent}`}
            item={view.item}
            plan={plan.current}
            guard={guard}
            onAdded={() => {
              // The form asks for a refresh itself, but it is torn down
              // as the view changes, and a refresh requested from an
              // unmounting form can be lost (PlanAddDrawers). The
              // drawer outlives it, so it asks again.
              router.refresh();
              guard.current = null;
              setView(view.back);
            }}
          />
        ) : (
          <p className={styles.muted}>Open the plan to add to it.</p>
        )}
      </>
    );
  } else if (view?.kind === "commitment") {
    const entry = commitments.current.get(view.id);
    const at = view.order.indexOf(view.id);
    const prevId = at > 0 ? view.order[at - 1] : null;
    const nextId = at >= 0 && at < view.order.length - 1 ? view.order[at + 1] : null;
    const step = (id: string | null) => {
      if (id) go({ ...view, id });
    };
    title = entry?.c.description ?? "Commitment";
    eyebrow = entry ? "Commitment" : undefined;
    meta = entry ? <DrawerChips chips={commitmentChips(entry.c, entry.ctx.todayIso)} /> : null;
    body = (
      <>
        <nav className={styles.stepper} aria-label="Move between commitments">
          {backButton(view.back) ?? <span />}
          {view.order.length > 1 ? (
            <span className={styles.steps}>
              <button
                type="button"
                className={styles.arrow}
                onClick={() => step(prevId)}
                disabled={!prevId}
                aria-label="Previous commitment"
                title="Previous commitment"
              >
                ‹
              </button>
              <span className={styles.position}>
                {at + 1} of {view.order.length}
              </span>
              <button
                type="button"
                className={styles.arrow}
                onClick={() => step(nextId)}
                disabled={!nextId}
                aria-label="Next commitment"
                title="Next commitment"
              >
                ›
              </button>
            </span>
          ) : null}
        </nav>
        {entry ? (
          <CommitmentPanel
            key={view.id}
            c={entry.c}
            ctx={entry.ctx}
            guard={guard}
            onOpenIssue={(id) => go({ kind: "issue", id })}
            canOpenIssue={(id) => issues.current.has(id)}
            onOpenPriority={(id) => go({ kind: "plan", ref: { kind: "priority", id }, back: view })}
            canOpenPriority={canOpenPriority}
          />
        ) : (
          <p className={styles.muted}>This commitment is no longer on the list.</p>
        )}
      </>
    );
  }

  // Previous and next from the keyboard too, outside a text field: the
  // weekly meeting runs through the list with the drawer open.
  useEffect(() => {
    if (view?.kind !== "commitment") return;
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const v = viewRef.current;
      if (v?.kind !== "commitment") return;
      const at = v.order.indexOf(v.id);
      const id = e.key === "ArrowLeft" ? v.order[at - 1] : v.order[at + 1];
      if (id) {
        e.preventDefault();
        go({ ...v, id });
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view?.kind, go]);

  return (
    <AssignsOthersContext.Provider value={assignsOthers}>
    <WorkDrawerContext.Provider value={api}>
      {children}
      <Drawer
        open={view !== null}
        onClose={() => go("close")}
        eyebrow={eyebrow}
        title={title}
        meta={meta}
        name="work"
      >
        <div className={styles.drawerBody}>{body}</div>
      </Drawer>
      <ConfirmDialog
        open={asking !== null}
        title="Save your changes?"
        message="You've changed this and not saved it yet."
        confirmLabel="Save"
        cancelLabel="Discard"
        tone="primary"
        pending={savingOnLeave}
        onConfirm={async () => {
          const next = asking;
          setSavingOnLeave(true);
          const ok = (await guard.current?.save()) ?? true;
          setSavingOnLeave(false);
          setAsking(null);
          if (!ok || next === null) return;
          guard.current = null;
          setView(next === "close" ? null : next);
        }}
        onCancel={() => {
          const next = asking;
          setAsking(null);
          guard.current = null;
          if (next !== null) setView(next === "close" ? null : next);
        }}
        onDismiss={() => setAsking(null)}
      />
      {undo ? (
        <div className={styles.undoChip} role="status" aria-live="polite" key={undo.key}>
          {undo.label}
          <button
            type="button"
            className={styles.undoButton}
            onClick={() => {
              undo.run();
              setUndo(null);
            }}
          >
            Undo
          </button>
        </div>
      ) : null}
    </WorkDrawerContext.Provider>
    </AssignsOthersContext.Provider>
  );
}

function commitmentCtxFromIssue(c: CommitmentWithMeta, ctx: IssueContext): CommitmentContext {
  const mine = ctx.isAdmin || (c.owner_id !== null && c.owner_id === ctx.currentUserId);
  return {
    roster: ctx.roster,
    priorityOptions: ctx.priorityOptions,
    functionalAreaOptions: ctx.functionalAreaOptions,
    todayIso: ctx.todayIso,
    canResolve: mine,
    // The owner or an admin, as on /commitments (canWriteOwnedRow).
    canLink: mine,
    canReassign: mine,
    currentUserId: ctx.currentUserId,
    isAdmin: ctx.isAdmin,
  };
}

// ---- A Save button and its "Saved" ---------------------------------

function SaveBar({
  dirty,
  pending,
  saved,
  error,
  onSave,
  label = "Save",
}: {
  dirty: boolean;
  pending: boolean;
  saved: boolean;
  error: string | null;
  onSave: () => void;
  label?: string;
}) {
  return (
    <div className={styles.saveBar}>
      <button type="button" className={styles.save} onClick={onSave} disabled={!dirty || pending}>
        {pending ? "Saving…" : label}
      </button>
      {saved && !dirty ? (
        <span className={styles.saved} role="status">
          <span aria-hidden>✓</span> Saved
        </span>
      ) : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

function sameNotes(a: NotesDoc | null | undefined, b: NotesDoc | null | undefined): boolean {
  return JSON.stringify(cleanNotes(a ?? null)) === JSON.stringify(cleanNotes(b ?? null));
}

// ---- An issue ------------------------------------------------------

function IssueFields({
  title,
  setTitle,
  want,
  setWant,
  notes,
  setNotes,
  notesKey,
  canEdit,
  autoFocus,
}: {
  title: string;
  setTitle: (v: string) => void;
  want: string;
  setWant: (v: string) => void;
  notes: NotesDoc | null | undefined;
  setNotes: (v: NotesDoc | null) => void;
  notesKey: string;
  canEdit: boolean;
  autoFocus?: boolean;
}) {
  // Focus after the drawer's own effect, which puts focus on the panel
  // when it opens: a plain autoFocus would land and then be moved.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    const t = setTimeout(() => titleRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [autoFocus]);

  if (!canEdit) {
    return (
      <div className={styles.fields}>
        <Field label="Description">
          <p className={styles.readText}>{title}</p>
        </Field>
        <Field label="What do we want">
          <p className={want ? styles.readText : styles.muted}>{want || "Not yet defined."}</p>
        </Field>
        <Field label="Notes">
          <NotesView notes={notes} />
        </Field>
      </div>
    );
  }
  return (
    <div className={styles.fields}>
      <Field label="Description" htmlFor="work-issue-title">
        <textarea
          id="work-issue-title"
          className={styles.textarea}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          rows={2}
          maxLength={200}
          placeholder="A problem, tension or unresolved question"
          ref={titleRef}
        />
      </Field>
      <Field label="What do we want" htmlFor="work-issue-want">
        <textarea
          id="work-issue-want"
          className={styles.textarea}
          value={want}
          onChange={(e) => setWant(e.target.value)}
          rows={2}
          placeholder="The outcome you want here"
        />
      </Field>
      <Field label="Notes">
        <NotesEditor key={notesKey} initial={notes} onChange={setNotes} label="Issue notes" />
      </Field>
    </div>
  );
}

function IssuePanel({
  issue,
  ctx,
  guard,
}: {
  issue: IssueWithCommitments;
  ctx: IssueContext;
  guard: React.MutableRefObject<Guard | null>;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(issue.title);
  const [want, setWant] = useState(issue.desired_outcome ?? "");
  const [notes, setNotes] = useState<NotesDoc | null>(issue.notes ?? null);
  const [base, setBase] = useState({ title: issue.title, want: issue.desired_outcome ?? "", notes: issue.notes ?? null });
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty =
    ctx.canEdit &&
    (title.trim() !== base.title.trim() || want.trim() !== base.want.trim() || !sameNotes(notes, base.notes));

  async function save(): Promise<boolean> {
    if (!title.trim()) {
      setError("Describe the issue first.");
      return false;
    }
    setPending(true);
    setError(null);
    const result = await saveIssueAction(issue.id, { title, desiredOutcome: want, notes });
    setPending(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    setBase({ title: result.issue.title, want: result.issue.desired_outcome ?? "", notes: result.issue.notes ?? null });
    setTitle(result.issue.title);
    setWant(result.issue.desired_outcome ?? "");
    setSaved(true);
    router.refresh();
    return true;
  }

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    guard.current = { dirty: () => dirtyRef.current, save: () => saveRef.current() };
  }, [guard]);

  // Finished first, so the list reads as history then live work, as
  // the issues page has always shown it.
  const thread = splitThread(issue.commitments);
  const open = thread.active ? [thread.active, ...thread.otherOpen] : thread.otherOpen;
  const lines = [...thread.completed, ...open];

  return (
    <>
      <IssueFields
        title={title}
        setTitle={setTitle}
        want={want}
        setWant={setWant}
        notes={notes}
        setNotes={setNotes}
        notesKey={issue.id}
        canEdit={ctx.canEdit}
      />
      {ctx.canEdit ? <SaveBar dirty={dirty} pending={pending} saved={saved} error={error} onSave={() => void save()} /> : null}

      <section className={styles.section} aria-labelledby="work-issue-commitments">
        <h3 id="work-issue-commitments" className={styles.sectionTitle}>
          Commitments
        </h3>
        {lines.length > 0 ? (
          <ul className={styles.commitmentList}>
            {lines.map((c) => {
              const cctx = commitmentCtxFromIssue(c, ctx);
              return (
                <CommitmentRow
                  key={c.id}
                  commitment={c}
                  priorityOptions={ctx.priorityOptions}
                  functionalAreaOptions={ctx.functionalAreaOptions}
                  roster={ctx.roster}
                  todayIso={ctx.todayIso}
                  canResolve={cctx.canResolve}
                  canReassign={cctx.canReassign}
                  // The row hides its link chip here (hidePriority);
                  // this is what the commitment drawer reads.
                  canLink={cctx.canLink}
                  hidePriority
                  inDrawer
                  currentUserId={ctx.currentUserId}
                  isAdmin={ctx.isAdmin}
                />
              );
            })}
          </ul>
        ) : (
          <p className={styles.muted}>No commitments yet.</p>
        )}
        {ctx.canAdd ? <AddCommitment issueId={issue.id} ctx={ctx} /> : null}
      </section>
    </>
  );
}

function NewIssuePanel({
  guard,
  onCreated,
}: {
  guard: React.MutableRefObject<Guard | null>;
  onCreated: (issue: IssueWithCommitments) => void;
}) {
  const [title, setTitle] = useState("");
  const [want, setWant] = useState("");
  const [notes, setNotes] = useState<NotesDoc | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = Boolean(title.trim() || want.trim() || cleanNotes(notes));

  async function save(): Promise<boolean> {
    if (!title.trim()) {
      setError("Describe the issue first.");
      return false;
    }
    setPending(true);
    setError(null);
    const result = await createIssueFromDrawerAction({ title, desiredOutcome: want, notes });
    setPending(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    onCreated({ ...result.issue, commitments: [] });
    return true;
  }

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    guard.current = { dirty: () => dirtyRef.current, save: () => saveRef.current() };
  }, [guard]);

  return (
    <>
      <IssueFields
        title={title}
        setTitle={setTitle}
        want={want}
        setWant={setWant}
        notes={notes}
        setNotes={setNotes}
        notesKey="new"
        canEdit
        autoFocus
      />
      <SaveBar
        dirty={Boolean(title.trim())}
        pending={pending}
        saved={false}
        error={error}
        onSave={() => void save()}
        label="Add issue"
      />
      <p className={styles.muted}>Once it is added you can add its commitments here.</p>
    </>
  );
}

// Adding a commitment on the issue, in place. The same action as the
// row it replaces on the issues page (createCommitmentAction): a
// description, an owner (anyone in the company, or an admin for it,
// picks anyone on the roster; 0293) and a due date.
function AddCommitment({ issueId, ctx }: { issueId: string; ctx: IssueContext }) {
  const pickOwner = useCanPickOwner(ctx.isAdmin);
  const [description, setDescription] = useState("");
  const [ownerId, setOwnerId] = useState(ctx.currentUserId);
  const [due, setDue] = useState(ctx.todayIso);
  // Notes can go on with it (Jason, 2026-10-17). Saved straight after
  // the commitment is made, by the same action the commitment panel
  // uses. The key empties the editor after each add.
  const [notes, setNotes] = useState<NotesDoc | null>(null);
  const [notesKey, setNotesKey] = useState(0);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  function add() {
    if (!description.trim()) return;
    const fd = new FormData();
    fd.set("issue_id", issueId);
    fd.set("description", description);
    fd.set("owner_id", ownerId);
    fd.set("due_date", due);
    setError(null);
    startTransition(async () => {
      const result = await createCommitmentAction({ ok: false, message: "" }, fd);
      if (result && "ok" in result && !result.ok) {
        setError(result.message);
        return;
      }
      if (notes && result.ok) {
        const saved = await saveCommitmentNotesAction(result.commitment.id, notes);
        if (!saved.ok) {
          setError(`The commitment was added, but its notes did not save: ${saved.message}`);
          return;
        }
      }
      setDescription("");
      setNotes(null);
      setNotesKey((k) => k + 1);
      setDue(ctx.todayIso);
      setOwnerId(ctx.currentUserId);
      inputRef.current?.focus();
    });
  }

  return (
    <div className={styles.addCommitment}>
      <label htmlFor={`work-add-${issueId}`} className={styles.label}>
        New commitment
      </label>
      <textarea
        id={`work-add-${issueId}`}
        ref={inputRef}
        className={styles.textarea}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            add();
          }
        }}
        rows={2}
        placeholder="What will we do this week?"
        disabled={pending}
      />
      <span className={styles.label} aria-hidden>
        Notes
      </span>
      <NotesEditor key={notesKey} initial={null} onChange={setNotes} label="New commitment notes" />
      <div className={styles.addRow}>
        {pickOwner ? (
          <select
            className={styles.select}
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
            aria-label="Owner"
            disabled={pending}
          >
            {ctx.roster.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
        ) : (
          <span className={styles.readText}>
            {ctx.roster.find((p) => p.id === ctx.currentUserId)?.full_name ?? "You"}
          </span>
        )}
        <input
          type="date"
          className={styles.date}
          value={due}
          onChange={(e) => setDue(e.target.value)}
          aria-label="Due date"
          disabled={pending}
        />
        <button type="button" className={styles.save} onClick={add} disabled={pending || !description.trim()}>
          {pending ? "Adding…" : "Add"}
        </button>
      </div>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

// ---- A new commitment (the add-panel switch) -------------------------
//
// "Add a commitment" opens this, as "Add an issue" opens a new issue
// (Jason, 2026-10-19). The same fields the always-open add row had,
// and the same action (createCommitmentAction): what, linked to, an
// owner (an admin picks anyone, everyone else adds their own), a due
// date or every week, and notes. After it is added the form empties
// and stays open, so a meeting can add the next one straight away;
// the new row shows in the list behind it.
function NewCommitmentPanel({
  ctx,
  guard,
  onAdded,
}: {
  ctx: NewCommitmentContext;
  guard: React.MutableRefObject<Guard | null>;
  onAdded: () => void;
}) {
  const pickOwner = useCanPickOwner(ctx.isAdmin);
  const pinned = ctx.fixedPriorityId ?? null;
  const blankLink = pinned ? `priority:${pinned}` : "none";
  const [description, setDescription] = useState("");
  const [link, setLink] = useState(blankLink);
  const [ownerId, setOwnerId] = useState(ctx.currentUserId);
  const [due, setDue] = useState(ctx.thisFriday);
  const [ongoing, setOngoing] = useState(false);
  const [notes, setNotes] = useState<NotesDoc | null>(null);
  const [notesKey, setNotesKey] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dirty = Boolean(description.trim() || cleanNotes(notes));

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function save(): Promise<boolean> {
    if (!description.trim()) {
      setError("Say what the commitment is.");
      return false;
    }
    const target = linkTarget(link);
    const fd = new FormData();
    fd.set("description", description);
    fd.set("week_ending", ctx.thisFriday);
    fd.set("due_date", due);
    fd.set("owner_id", ownerId);
    fd.set("is_ongoing", ongoing ? "true" : "false");
    fd.set("priority_id", target.type === "priority" ? target.id : "");
    fd.set("functional_area_id", target.type === "functional_area" ? target.id : "");
    setPending(true);
    setError(null);
    setAdded(null);
    const result = await createCommitmentAction({ ok: false, message: "" }, fd);
    if (!result.ok) {
      setPending(false);
      setError(result.message);
      return false;
    }
    if (notes) {
      const saved = await saveCommitmentNotesAction(result.commitment.id, notes);
      if (!saved.ok) {
        setPending(false);
        setError(`The commitment was added, but its notes did not save: ${saved.message}`);
        return false;
      }
    }
    setPending(false);
    setAdded(description.trim());
    setDescription("");
    setLink(blankLink);
    setOwnerId(ctx.currentUserId);
    setDue(ctx.thisFriday);
    setOngoing(false);
    setNotes(null);
    setNotesKey((k) => k + 1);
    onAdded();
    inputRef.current?.focus();
    return true;
  }

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    guard.current = { dirty: () => dirtyRef.current, save: () => saveRef.current() };
  }, [guard]);

  return (
    <>
      <Field label="What" htmlFor="work-new-commitment-what">
        <textarea
          id="work-new-commitment-what"
          ref={inputRef}
          className={styles.textarea}
          value={description}
          onChange={(e) => {
            setAdded(null);
            setDescription(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void save();
            }
          }}
          rows={2}
          placeholder="A specific step you can check off."
          aria-label="New commitment"
          disabled={pending}
        />
      </Field>
      {pinned ? null : (
        <Field label="Linked to" htmlFor="work-new-commitment-link">
          <select
            id="work-new-commitment-link"
            className={styles.select}
            value={link}
            onChange={(e) => setLink(e.target.value)}
            disabled={pending}
          >
            <option value="none">Nothing (operational)</option>
            <PriorityOptgroups options={ctx.priorityOptions} label="Priorities" />
            {ctx.functionalAreaOptions.length > 0 ? (
              <optgroup label="Functional areas">
                {ctx.functionalAreaOptions.map((f) => (
                  <option key={f.id} value={`functional_area:${f.id}`}>
                    {f.title}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </Field>
      )}
      <Field label="Owner" htmlFor={pickOwner ? "work-new-commitment-owner" : undefined}>
        {pickOwner ? (
          <select
            id="work-new-commitment-owner"
            className={styles.select}
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
            disabled={pending}
          >
            {ctx.roster.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
        ) : (
          <span className={styles.readText}>
            {ctx.roster.find((p) => p.id === ctx.currentUserId)?.full_name ?? "You"}
          </span>
        )}
      </Field>
      <Field label="Due date" htmlFor="work-new-commitment-due">
        <input
          id="work-new-commitment-due"
          type="date"
          className={styles.date}
          value={due}
          onChange={(e) => setDue(e.target.value)}
          disabled={pending || ongoing}
        />
      </Field>
      <label className={styles.checkLine}>
        <input type="checkbox" checked={ongoing} onChange={(e) => setOngoing(e.target.checked)} disabled={pending} />
        Repeats every week
      </label>
      <Field label="Notes">
        <NotesEditor key={notesKey} initial={null} onChange={setNotes} label="New commitment notes" />
      </Field>
      <div className={styles.saveBar}>
        <button
          type="button"
          className={styles.save}
          data-testid="commitment-add-submit"
          onClick={() => void save()}
          disabled={pending || !description.trim()}
        >
          {pending ? "Adding…" : "Add commitment"}
        </button>
        {added && !dirty ? (
          <span className={styles.saved} role="status">
            <span aria-hidden>✓</span> Added. Add another, or close.
          </span>
        ) : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}

// ---- A commitment --------------------------------------------------

function CommitmentPanel({
  c,
  ctx,
  guard,
  onOpenIssue,
  canOpenIssue,
  onOpenPriority,
  canOpenPriority,
}: {
  c: CommitmentWithMeta;
  ctx: CommitmentContext;
  guard: React.MutableRefObject<Guard | null>;
  onOpenIssue: (id: string) => void;
  canOpenIssue: (id: string) => boolean;
  onOpenPriority: (id: string) => void;
  canOpenPriority: (id: string) => boolean;
}) {
  const router = useRouter();
  // The same rights the row uses (CommitmentRow): the description and
  // notes are the owner's or an admin's; reassigning and rescheduling
  // follow canReassign and canResolve. A look-only row edits nothing.
  const canEdit = !ctx.readOnly && (ctx.isAdmin || c.owner_id === ctx.currentUserId);
  const isOpen = c.status === "open";
  const isParked = c.parked_at !== null;
  const canMove = ctx.canResolve && isOpen && !isParked;

  // Linked to, as one select value: the issue it came from (kept, never
  // chosen), a priority, a functional area, or nothing. The same
  // choices and rule as the row's link chip: the owner or an admin,
  // while it is open (changeCommitmentLinkAction).
  const canLink = ctx.canLink && isOpen;
  const initial = {
    description: c.description,
    ownerId: c.owner_id ?? "",
    due: c.due_date,
    notes: c.notes ?? null,
    link: linkValue(c),
  };
  const [base, setBase] = useState(initial);
  const [description, setDescription] = useState(initial.description);
  const [ownerId, setOwnerId] = useState(initial.ownerId);
  const [due, setDue] = useState(initial.due);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState<NotesDoc | null>(initial.notes);
  const [link, setLink] = useState(initial.link);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A refresh while the drawer is open (a quick action on the row
  // behind it) moves the baseline for the fields nobody has touched.
  useEffect(() => {
    setBase((b) => {
      if (description === b.description) setDescription(c.description);
      if (ownerId === b.ownerId) setOwnerId(c.owner_id ?? "");
      if (due === b.due) setDue(c.due_date);
      if (link === b.link) setLink(linkValue(c));
      return { description: c.description, ownerId: c.owner_id ?? "", due: c.due_date, notes: c.notes ?? null, link: linkValue(c) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c]);

  const descChanged = canEdit && description.trim() !== base.description.trim();
  const ownerChanged = ctx.canReassign && ownerId !== base.ownerId && ownerId !== "";
  const dueChanged = canMove && due !== base.due && due !== "";
  const notesChanged = canEdit && !sameNotes(notes, base.notes);
  const linkChanged = canLink && link !== base.link;
  const dirty = descChanged || ownerChanged || dueChanged || notesChanged || linkChanged;
  const needsReason = dueChanged && !ctx.isAdmin;

  async function save(): Promise<boolean> {
    setError(null);
    if (descChanged && !description.trim()) {
      setError("Describe the commitment first.");
      return false;
    }
    if (needsReason && !reason.trim()) {
      setError("Add a short reason for moving the date.");
      return false;
    }
    setPending(true);
    const steps: Array<() => Promise<{ ok: boolean; message?: string }>> = [];
    if (descChanged) steps.push(() => updateCommitmentDescriptionAction(c.id, description));
    if (ownerChanged) steps.push(() => reassignCommitmentAction(c.id, ownerId));
    if (dueChanged) steps.push(() => rescheduleCommitmentAction(c.id, due, reason.trim() || null));
    if (notesChanged) steps.push(() => saveCommitmentNotesAction(c.id, notes));
    if (linkChanged) steps.push(() => changeCommitmentLinkAction(c.id, linkTarget(link)));
    for (const step of steps) {
      const result = await step();
      if (!result.ok) {
        setPending(false);
        setError(result.message ?? "Couldn't save that change.");
        router.refresh();
        return false;
      }
    }
    setPending(false);
    setBase({ description: description.trim(), ownerId, due, notes: cleanNotes(notes), link });
    setReason("");
    setSaved(true);
    router.refresh();
    return true;
  }

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    guard.current = { dirty: () => dirtyRef.current, save: () => saveRef.current() };
  }, [guard]);

  const ownerName = ownerLabel(c);
  const anyEdit = canEdit || ctx.canReassign || canMove || canLink;

  return (
    <>
      <div className={styles.fields}>
        <Field label="What" htmlFor="work-commitment-what">
          {canEdit ? (
            <textarea
              id="work-commitment-what"
              className={styles.textarea}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
            />
          ) : (
            <p className={styles.readText}>{c.description}</p>
          )}
        </Field>

        <div className={styles.pair}>
          <Field label="Owner" htmlFor="work-commitment-owner">
            {ctx.canReassign ? (
              <select
                id="work-commitment-owner"
                className={styles.select}
                value={ownerId}
                onChange={(e) => setOwnerId(e.target.value)}
              >
                {ownerId === "" ? <option value="">Unassigned</option> : null}
                {/* An owner who is not on the roster (they left) keeps
                    their own option. Without it the browser showed the
                    roster's first name, as if they owned it. */}
                {ownerId !== "" && !ctx.roster.some((p) => p.id === ownerId) ? (
                  <option value={ownerId}>{ownerLabel({ owner_id: ownerId, owner: c.owner_id === ownerId ? c.owner : null })}</option>
                ) : null}
                {ctx.roster.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name}
                  </option>
                ))}
              </select>
            ) : (
              <p className={styles.readText}>{ownerName}</p>
            )}
          </Field>
          <Field label="Due date" htmlFor="work-commitment-due">
            {isParked ? (
              <p className={styles.muted}>Parked, no date</p>
            ) : canMove ? (
              <input
                id="work-commitment-due"
                type="date"
                className={styles.date}
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
            ) : (
              <p className={styles.readText}>{dueLabel(c)}</p>
            )}
          </Field>
        </div>

        {needsReason ? (
          <Field label="Reason for moving the date" htmlFor="work-commitment-reason">
            <textarea
              id="work-commitment-reason"
              className={styles.textarea}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              placeholder="Enter a reason for moving the due date"
            />
          </Field>
        ) : null}

        <div className={styles.pair}>
          <Field label="Status">
            <span>
              <CommitmentResolutionChip commitment={c} />
            </span>
          </Field>
          <Field label="Linked to" htmlFor={canLink ? "work-commitment-link" : undefined}>
            {canLink ? (
              <>
                <select
                  id="work-commitment-link"
                  className={styles.select}
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                >
                  {c.issue ? <option value="issue">Issue: {c.issue.title}</option> : null}
                  <option value="none">Nothing (operational)</option>
                  <PriorityOptgroups options={ctx.priorityOptions} label="Priorities (open quarter)" />
                  {/* A priority from an earlier quarter stays listed
                      while it is the one linked, so the select can
                      show it. */}
                  {c.priority && !ctx.priorityOptions.some((p) => p.id === c.priority!.id) ? (
                    <option value={`priority:${c.priority.id}`}>{c.priority.title}</option>
                  ) : null}
                  {ctx.functionalAreaOptions.length > 0 ? (
                    <optgroup label="Functional areas">
                      {ctx.functionalAreaOptions.map((f) => (
                        <option key={f.id} value={`functional_area:${f.id}`}>
                          {f.title}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                  {c.functionalArea && !ctx.functionalAreaOptions.some((f) => f.id === c.functionalArea!.id) ? (
                    <option value={`functional_area:${c.functionalArea.id}`}>{c.functionalArea.title}</option>
                  ) : null}
                </select>
                {c.issue && link === "issue" ? (
                  canOpenIssue(c.issue.id) ? (
                    <button type="button" className={styles.linkButton} onClick={() => onOpenIssue(c.issue!.id)}>
                      Open the issue
                    </button>
                  ) : (
                    <Link href={`/issues?issue=${c.issue.id}`} className={styles.linkButton}>
                      Open the issue
                    </Link>
                  )
                ) : c.priority && link === `priority:${c.priority.id}` ? (
                  canOpenPriority(c.priority.id) ? (
                    <button type="button" className={styles.linkButton} onClick={() => onOpenPriority(c.priority!.id)}>
                      Open the priority
                    </button>
                  ) : (
                    <Link href={planItemHref("priority", c.priority.id)} className={styles.linkButton}>
                      Open the priority
                    </Link>
                  )
                ) : null}
              </>
            ) : c.issue ? (
              canOpenIssue(c.issue.id) ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenIssue(c.issue!.id)}>
                  Issue: {c.issue.title}
                </button>
              ) : (
                <Link href={`/issues?issue=${c.issue.id}`} className={styles.linkButton}>
                  Issue: {c.issue.title}
                </Link>
              )
            ) : c.priority ? (
              canOpenPriority(c.priority.id) ? (
                <button type="button" className={styles.linkButton} onClick={() => onOpenPriority(c.priority!.id)}>
                  Priority: {c.priority.title}
                </button>
              ) : (
                <Link href={planItemHref("priority", c.priority.id)} className={styles.linkButton}>
                  Priority: {c.priority.title}
                </Link>
              )
            ) : c.functionalArea ? (
              <p className={styles.readText}>Function: {c.functionalArea.title}</p>
            ) : (
              <p className={styles.muted}>Nothing</p>
            )}
          </Field>
        </div>

        <Field label="Notes">
          {canEdit ? (
            <NotesEditor key={c.id} initial={c.notes ?? null} onChange={setNotes} label="Commitment notes" />
          ) : (
            <NotesView notes={c.notes} />
          )}
        </Field>
      </div>
      {anyEdit ? <SaveBar dirty={dirty} pending={pending} saved={saved} error={error} onSave={() => void save()} /> : null}
    </>
  );
}

function linkValue(c: CommitmentWithMeta): string {
  if (c.issue) return "issue";
  if (c.priority) return `priority:${c.priority.id}`;
  if (c.functionalArea) return `functional_area:${c.functionalArea.id}`;
  return "none";
}

// Only called once the value has changed, so never "issue": an issue
// is kept, never chosen.
function linkTarget(v: string): LinkTarget {
  const [type, id] = v.split(":");
  if (type === "priority" && id) return { type: "priority", id };
  if (type === "functional_area" && id) return { type: "functional_area", id };
  return { type: "none" };
}

// One line of help under a field's label, so each box says what it is
// for. Keyed by label so the issue, commitment and "new" panels agree.
const FIELD_HINTS: Record<string, string> = {
  Description: "A problem, tension or unresolved question.",
  "What do we want": "The outcome you want here.",
  What: "One clear action someone can finish.",
  Owner: "The one person doing it.",
  "Due date": "The date they agree to.",
  "Linked to": "The issue or priority this moves forward.",
  Notes: "Context, options and what was decided.",
};

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  const hint = FIELD_HINTS[label];
  return (
    <div className={styles.field}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className={styles.label}>
          {label}
        </label>
      ) : (
        <span className={styles.label}>{label}</span>
      )}
      {hint ? <p className={styles.hint}>{hint}</p> : null}
      {children}
    </div>
  );
}

// The priorities in a Linked to select, one <optgroup> per thing they
// sit under ("Focus area › Goal"), in the order the list arrives:
// the plan's order, A to Z inside each (linkable-priorities.ts). A
// list with no groups at all is one group under `label`.
function PriorityOptgroups({ options, label }: { options: PriorityOption[]; label: string }) {
  if (options.length === 0) return null;
  const grouped = options.some((o) => o.group);
  return (
    <>
      {priorityGroups(options).map(({ group, options: inGroup }) => (
        <optgroup key={group ?? "none"} label={grouped ? (group ?? "Not under a goal or focus area") : label}>
          {inGroup.map((p) => (
            <option key={p.id} value={`priority:${p.id}`}>
              {p.title}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}
