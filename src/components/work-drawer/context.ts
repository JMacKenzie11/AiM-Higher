"use client";

import { createContext, useContext, useEffect } from "react";
import type { CommitmentWithMeta } from "@/lib/commitments/service";
import type { IssueWithCommitments } from "@/lib/issues/service";
import type { Cascade } from "@/lib/plan/service";
import { planItemHref, type PlanItemKind } from "@/lib/plan/item-href";
import type { Priority, Profile } from "@/lib/types";

// THE WORK DRAWER: one drawer for an issue or a commitment, on every
// page that lists them (Jason, 2026-10-16).
//
// Rows do not pass their data to the drawer when they open it. They
// REGISTER it, every render, and the drawer reads the open item from
// that registry. So after a save, when the page refreshes and the rows
// render with the new data, the open drawer shows it too, without
// fetching anything of its own. This file is the rows' half: the
// context, its types and the hooks. The drawer is WorkDrawerProvider.

export type Roster = Array<Pick<Profile, "id" | "full_name">>;

// A priority a commitment can be linked to. `group` is what it sits
// under, from linkable-priorities.ts; the drawer's selects show the
// groups, in the order the list arrives.
export type PriorityOption = Pick<Priority, "id" | "title"> & { group?: string | null };

// What a commitment row knows about who is looking at it, which the
// drawer needs to offer the same edits the row does.
export type CommitmentContext = {
  roster: Roster;
  priorityOptions: PriorityOption[];
  functionalAreaOptions: Array<{ id: string; title: string }>;
  todayIso: string;
  canResolve: boolean;
  canLink: boolean;
  canReassign: boolean;
  currentUserId: string;
  isAdmin: boolean;
  // The row is look-only (CommitmentRow's readOnly), so the drawer
  // offers no edits either.
  readOnly?: boolean;
};

export type IssueContext = {
  roster: Roster;
  priorityOptions: PriorityOption[];
  // For the commitment drawer's Linked to picker.
  functionalAreaOptions: Array<{ id: string; title: string }>;
  todayIso: string;
  currentUserId: string;
  isAdmin: boolean;
  canEdit: boolean;
  // Whether this person may add a commitment on it (canOwnWorkIn).
  canAdd: boolean;
};

// What "Add a commitment" knows when it opens the drawer on a new
// commitment (the add-panel switch): the same choices the add row
// offered. `fixedPriorityId` pins the link on a priority's own page.
export type NewCommitmentContext = {
  roster: Roster;
  priorityOptions: PriorityOption[];
  functionalAreaOptions: Array<{ id: string; title: string }>;
  thisFriday: string;
  currentUserId: string;
  isAdmin: boolean;
  fixedPriorityId?: string | null;
};

// ---- The plan (Jason, 2026-12-05) ----
//
// A focus area, goal or priority opens in this same drawer, on /plan
// and on the weekly meeting's Strategy step, in place of the pages
// they used to have. The plan registers itself whole, the same way
// rows register: PlanView hands over the cascade it rendered, and the
// drawer reads the open item from it. After a save the page refreshes,
// registers again, and the drawer shows the new data.

export type { PlanItemKind };
export { planItemHref };
export type PlanItemRef = { kind: PlanItemKind; id: string };

// A new focus area, goal or priority. `parent` is the wire form of a
// parent ref (lib/plan/parent-ref): "" for none, "sfa:<id>" or
// "goal:<id>". A goal's parent can only be a focus area.
export type NewPlanItem = { what: PlanItemKind; parent: string };

export type PlanDrawerData = {
  companyId: string;
  cascade: Cascade;
  // Every commitment under a priority on screen, by priority id,
  // earliest week first. Parked and deleted ones are left out.
  commitments: Record<string, CommitmentWithMeta[]>;
  // The commitments this person may resolve and reassign
  // (canWriteOwnedRow, decided on the server).
  writable: string[];
  // Who a commitment can go to (getAssignablePeople: the team and the
  // people assigned to it).
  roster: Roster;
  // Who can own a goal or priority, or sponsor a focus area: the
  // company's own people, as the plan's forms have always offered.
  planPeople: Roster;
  quarters: Array<{ id: string; label: string; status: string }>;
  quarterId: string | null;
  isAdmin: boolean;
  currentUserId: string;
  // May this person add a commitment in this company (canOwnWorkIn).
  canAddCommitment: boolean;
  // The priorities a commitment can be added to: the open quarter's,
  // not complete (linkable-priorities.ts). A completed priority, or one
  // in a closed quarter, offers no Add.
  linkablePriorityIds: string[];
  todayIso: string;
  thisFriday: string;
};

export type WorkDrawerApi = {
  registerCommitment: (c: CommitmentWithMeta, ctx: CommitmentContext) => void;
  registerIssue: (issue: IssueWithCommitments, ctx: IssueContext) => void;
  registerPlan: (plan: PlanDrawerData) => void;
  hasPlanItem: (ref: PlanItemRef) => boolean;
  openPlanItem: (ref: PlanItemRef) => void;
  openNewPlanItem: (item: NewPlanItem) => void;
  hasIssue: (id: string) => boolean;
  hasCommitment: (id: string) => boolean;
  // `from` is the element clicked: previous and next step through the
  // commitments listed around it, in the order they appear.
  openCommitment: (id: string, from: HTMLElement | null) => void;
  openIssue: (id: string) => void;
  openNewIssue: (ctx: IssueContext) => void;
  openNewCommitment: (ctx: NewCommitmentContext) => void;
  // Issues deleted with the undo chip still showing: hidden at once,
  // deleted when the chip goes.
  isIssueHidden: (id: string) => boolean;
  deleteIssueWithUndo: (id: string) => void;
  showUndo: (label: string, undo: () => void) => void;
};

export const WorkDrawerContext = createContext<WorkDrawerApi | null>(null);

export function useWorkDrawer(): WorkDrawerApi | null {
  return useContext(WorkDrawerContext);
}

export function useRegisterCommitment(c: CommitmentWithMeta, ctx: CommitmentContext) {
  const api = useWorkDrawer();
  useEffect(() => {
    api?.registerCommitment(c, ctx);
  });
}

export function useRegisterPlan(plan: PlanDrawerData) {
  const api = useWorkDrawer();
  useEffect(() => {
    api?.registerPlan(plan);
  });
}

export function useRegisterIssue(issue: IssueWithCommitments, ctx: IssueContext) {
  const api = useWorkDrawer();
  useEffect(() => {
    api?.registerIssue(issue, ctx);
  });
}
