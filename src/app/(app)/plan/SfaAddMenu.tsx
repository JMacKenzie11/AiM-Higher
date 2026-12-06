"use client";

import type { MouseEvent } from "react";
import { RowMenu, type RowMenuItem } from "@/components/ui/RowMenu";
import { PlusIcon } from "@/components/ui/PlusIcon";
import { useWorkDrawer } from "@/components/work-drawer/context";
import { formatParentRef } from "@/lib/plan/parent-ref";
import styles from "./plan.module.css";

// The one Add in a focus area's navy band (Jason, 2026-11-23). It
// replaced the two buttons at the foot of every card ("Add goal",
// "Add quarterly priority"), which made eight buttons the loudest
// thing on a page of four focus areas.
//
// Each opens the work drawer on a new goal or priority under this
// focus area (2026-12-05), where the plan's other adds open too.
//
// The band is the card's <summary>, so a click here would also fold
// the card. preventDefault on the wrapper cancels that; the menu
// itself is portalled, outside the summary.
export function SfaAddMenu({
  sfaId,
  sfaTitle,
  canAddPriority,
}: {
  sfaId: string;
  sfaTitle: string;
  canAddPriority: boolean;
}) {
  const drawer = useWorkDrawer();
  const parent = formatParentRef({ kind: "sfa", id: sfaId });
  const items: RowMenuItem[] = [
    { label: "Goal", onSelect: () => drawer?.openNewPlanItem({ what: "goal", parent }) },
  ];
  if (canAddPriority) {
    items.push({
      label: "Quarterly priority",
      onSelect: () => drawer?.openNewPlanItem({ what: "priority", parent }),
    });
  }

  const keepCardOpen = (e: MouseEvent) => {
    e.preventDefault();
  };

  return (
    <span className={styles.bandAddWrap} onClick={keepCardOpen}>
      <RowMenu
        label={
          <>
            <PlusIcon />
            Add
          </>
        }
        ariaLabel={`Add to ${sfaTitle}`}
        items={items}
        testId="sfa-add-menu"
        triggerClassName={styles.bandAdd}
      />
    </span>
  );
}
