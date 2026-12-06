"use client";

import { useEffect, useRef } from "react";
import styles from "./plan.module.css";

// Small client wrapper for the /plan cascade. It draws the page's bar
// and reveals the row a back link named (/plan#goal-<id>), opening
// whatever is collapsed above it first.
//
// EXPANDED, ALWAYS, ON ARRIVAL (Jason, 2026-12-06). Expand all and
// Collapse all are gone, and so is remembering each focus area's
// open/closed state in localStorage: the page opens with everything
// showing. A focus area or goal can still be folded by its own band
// for the visit. The bar's middle now holds Details | Overview.

export function PlanCascadeController({
  toolbarStart,
  toolbarMiddle,
  toolbarEnd,
  children,
}: {
  // The page's bar: the quarter at the left, Add at the right, and
  // the view switch between them.
  toolbarStart?: React.ReactNode;
  toolbarMiddle?: React.ReactNode;
  toolbarEnd?: React.ReactNode;
  children: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    revealAnchoredRow(container, window.location.hash);
  }, []);

  return (
    <>
      <div className={styles.toolbar}>
        {toolbarStart}
        <div className={styles.toolbarEndGroup}>
          {toolbarMiddle}
          {toolbarEnd}
        </div>
      </div>
      <div ref={containerRef}>{children}</div>
    </>
  );
}

// Open every <details> between the container and the anchored row,
// the row's own included, then bring it into view.
function revealAnchoredRow(container: HTMLElement, hash: string) {
  if (hash.length < 2) return;
  let target: HTMLElement | null = null;
  try {
    target = container.querySelector<HTMLElement>(
      `#${CSS.escape(decodeURIComponent(hash.slice(1)))}`
    );
  } catch {
    // A malformed fragment is a no-op, not a crash.
    return;
  }
  if (!target) return;

  let details: HTMLDetailsElement | null = target.closest("details");
  while (details && container.contains(details)) {
    if (!details.open) details.open = true;
    details = details.parentElement?.closest("details") ?? null;
  }

  // `center` rather than the default `start`: the row lands clear of
  // the sticky page header instead of underneath it.
  target.scrollIntoView({ block: "center" });
}
