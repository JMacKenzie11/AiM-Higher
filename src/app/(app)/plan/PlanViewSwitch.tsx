"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import styles from "./plan.module.css";

// Details | Overview, where Expand all / Collapse all used to be. A
// link rather than state, so the choice survives a refresh and can be
// shared, and works the same on /plan and in the meeting's Strategy
// step (which keeps its own query, hence building on the current one).

export type PlanViewMode = "details" | "overview";

export function PlanViewSwitch({ view }: { view: PlanViewMode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const hrefFor = (mode: PlanViewMode) => {
    const next = new URLSearchParams(params.toString());
    if (mode === "details") next.delete("view");
    else next.set("view", mode);
    next.delete("open");
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  return (
    <div className={styles.cascadeSwitch} role="group" aria-label="How to show the plan">
      {(["details", "overview"] as const).map((mode) => (
        <Link
          key={mode}
          href={hrefFor(mode)}
          scroll={false}
          className={styles.cascadeToggle}
          aria-current={view === mode ? "page" : undefined}
          data-testid={`plan-view-${mode}`}
        >
          {mode === "details" ? "Details" : "Overview"}
        </Link>
      ))}
    </div>
  );
}
