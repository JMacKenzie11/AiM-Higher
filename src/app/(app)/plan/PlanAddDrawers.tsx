"use client";

import { PlusIcon } from "@/components/ui/PlusIcon";
import { RowMenu } from "@/components/ui/RowMenu";
import { simplifyOn } from "@/lib/ui/simplify";
import {
  useWorkDrawer,
  type NewCommitmentContext,
  type PlanItemKind,
} from "@/components/work-drawer/context";
import styles from "./plan.module.css";

// The plan toolbar's add buttons: a focus area, goal, quarterly
// priority or commitment.
//
// They open the work drawer (2026-12-05), the one every plan item and
// commitment opens in, rather than a drawer of their own. One drawer
// on the page, so opening an item from the plan while an add is half
// done asks about the draft instead of stacking a second panel.
//
// The drawer outlives its forms. A form asks for a refresh when it
// succeeds and is torn down as the drawer moves on, which once lost
// that refresh (AddPanels, MobileAddMenu); the drawer asks again
// itself (WorkDrawerProvider, newPlan).

type Which = PlanItemKind | "commitment";

export function PlanAddDrawers({
  canAddPriority,
  commitmentCtx,
}: {
  // false when no quarter is open: a priority needs one.
  canAddPriority: boolean;
  // null when there is no priority to hang a commitment on, or this
  // person cannot add one.
  commitmentCtx: NewCommitmentContext | null;
}) {
  const drawer = useWorkDrawer();
  const open = (which: Which) => {
    if (!drawer) return;
    if (which === "commitment") {
      if (commitmentCtx) drawer.openNewCommitment(commitmentCtx);
      return;
    }
    drawer.openNewPlanItem({ what: which, parent: "" });
  };

  const buttons: Array<{ key: Which; label: string; shown: boolean }> = [
    { key: "sfa", label: "Add focus area", shown: true },
    { key: "goal", label: "Add goal", shown: true },
    { key: "priority", label: "Add quarterly priority", shown: canAddPriority },
    { key: "commitment", label: "Add commitment", shown: commitmentCtx !== null },
  ];
  const shown = buttons.filter((b) => b.shown);

  if (simplifyOn("main-action")) {
    // One Add for the page instead of four equal buttons (the
    // simplification review, change 1).
    return (
      <RowMenu
        label={
          <>
            <PlusIcon />
            Add
          </>
        }
        ariaLabel="Add to the plan"
        testId="plan-add-menu"
        triggerClassName={styles.toolbarAddButton}
        items={shown.map((b) => ({
          label: b.label.replace(/^Add /, "").replace(/^./, (c) => c.toUpperCase()),
          onSelect: () => open(b.key),
        }))}
      />
    );
  }

  return (
    <>
      {shown.map((b) => (
        <button
          key={b.key}
          type="button"
          className={styles.toolbarAddButton}
          data-testid={`add-${b.key}-button`}
          aria-haspopup="dialog"
          onClick={() => open(b.key)}
        >
          <PlusIcon />
          {b.label}
        </button>
      ))}
    </>
  );
}
