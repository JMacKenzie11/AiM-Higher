"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  planItemHref,
  useRegisterPlan,
  useWorkDrawer,
  type NewCommitmentContext,
  type NewPlanItem,
  type PlanDrawerData,
  type PlanItemKind,
} from "@/components/work-drawer/context";

// The plan's side of the work drawer (Jason, 2026-12-05): a focus
// area, goal or priority opens in the drawer instead of a page of its
// own, and so does adding one. See PlanPanels for the drawer's side.

// Hands the plan PlanView rendered to the drawer, every render, and
// opens the item a link names: /plan?open=priority:<id>, where the old
// detail pages now redirect. The plan registers first (the effects run
// in order), so the drawer has it; an item that is not on it, archived
// say, opens on a line saying so rather than on nothing. Once opened,
// ?open= comes off the address so a refresh does not open it again.
const OPEN = /^(sfa|goal|priority):([0-9a-f-]{36})$/i;

export function PlanDrawerBridge({ plan }: { plan: PlanDrawerData }) {
  useRegisterPlan(plan);
  const params = useSearchParams();
  const open = params.get("open");
  const drawer = useWorkDrawer();
  const done = useRef<string | null>(null);

  useEffect(() => {
    const m = open ? OPEN.exec(open) : null;
    if (!m || !drawer || done.current === open) return;
    done.current = open;
    drawer.openPlanItem({ kind: m[1].toLowerCase() as PlanItemKind, id: m[2] });
    const url = new URL(window.location.href);
    url.searchParams.delete("open");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [open, drawer]);

  return null;
}

// A focus area's, goal's or priority's title: opens it in the drawer.
// Still a real link to /plan?open=..., so a new tab or a copied link
// lands on the same thing.
export function PlanItemLink({
  kind,
  id,
  className,
  children,
}: {
  kind: PlanItemKind;
  id: string;
  className?: string;
  children: ReactNode;
}) {
  const drawer = useWorkDrawer();
  return (
    <a
      href={planItemHref(kind, id)}
      className={className}
      data-plan-item={`${kind}:${id}`}
      onClick={(e) => {
        if (!drawer || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        // The band it sits in is a <summary>: the click opens the item,
        // it does not fold the card.
        e.stopPropagation();
        drawer.openPlanItem({ kind, id });
      }}
    >
      {children}
    </a>
  );
}

// An Add that opens the drawer on a new focus area, goal, priority or
// commitment, the parent already chosen.
export function PlanAddButton({
  add,
  className,
  children,
  testId,
}: {
  add: { plan: NewPlanItem } | { commitment: NewCommitmentContext };
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  const drawer = useWorkDrawer();
  return (
    <button
      type="button"
      className={className}
      data-testid={testId}
      onClick={() => {
        if (!drawer) return;
        if ("plan" in add) drawer.openNewPlanItem(add.plan);
        else drawer.openNewCommitment(add.commitment);
      }}
    >
      {children}
    </button>
  );
}
