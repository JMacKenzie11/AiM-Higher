"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import styles from "./plan.module.css";

// Details | Overview, where Expand all / Collapse all used to be. A
// link rather than state, so the choice survives a refresh and can be
// shared, and works the same on /plan and in the meeting's Strategy
// step (which keeps its own query, hence building on the current one).

export type PlanViewMode = "details" | "overview";

// The quarter on show goes into both links (review of #709). Without
// `q` the page picks its quarter from `open`, which the drawer bridge
// takes off the address, so switching views could move a reader from
// the closed quarter they were sent to into the open one, unannounced.
export function PlanViewSwitch({
  view,
  quarterId,
}: {
  view: PlanViewMode;
  quarterId: string | null;
}) {
  const pathname = usePathname() ?? "/plan";
  const params = useSearchParams();
  const hrefFor = (mode: PlanViewMode) => {
    const next = new URLSearchParams(params.toString());
    if (quarterId && !next.has("q")) next.set("q", quarterId);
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
