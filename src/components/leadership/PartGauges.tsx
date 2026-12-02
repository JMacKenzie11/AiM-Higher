import type React from "react";
import type { StoredRubric } from "@/lib/leadership/rubric/stored";
import type { PartKey } from "@/lib/leadership/rubric/types";
import styles from "./PartGauges.module.css";

// THE RUBRIC PARTS AS GAUGES (2026-11-27; six parts since version 2,
// 2026-12-02). Each part by short name,
// five segments deepening from sky to navy, filled one at a time on load
// up to its level, and the level in a badge (chartreuse for a 5). On the
// meeting page's score card and the latest-meeting card on Meeting
// Summaries, so the two always look the same.

// Short names for the list; the full names are on How it was run, and
// in each badge's screen-reader text.
export const PART_SHORT: Record<PartKey, string> = {
  connection: "Connection",
  updates: "Updates",
  commitments: "Commitments",
  issues: "Issues",
  curiosity: "Curiosity",
  flow: "Flow",
};

// A meeting scored with version 1 keeps its ten part keys: those show
// by their full name.
function shortName(p: { key: string; name: string }): string {
  return (PART_SHORT as Record<string, string>)[p.key] ?? p.name;
}

// onNavy: drawn on a navy panel (the meeting page's score panel,
// 2026-11-29), so the empty segments and the ramp are light.
export function PartGauges({ parts, onNavy = false }: { parts: StoredRubric["parts"]; onNavy?: boolean }) {
  return (
    <ul
      className={styles.partList}
      data-tone={onNavy ? "navy" : undefined}
      style={{ "--rows": Math.ceil(parts.length / 2) } as React.CSSProperties}
      aria-label="Score for each part of the meeting"
    >
      {parts.map((p, row) => (
        <li key={p.key} className={styles.partItem}>
          <span className={styles.partShort}>{shortName(p)}</span>
          <span className={styles.gauge} aria-hidden="true">
            {/* Fills one segment at a time up to the level, each row a
                beat after the one before (--i, --row: the delay). data-n
                sets the segment's shade, sky to navy. */}
            {[1, 2, 3, 4, 5].map((n) => (
              <span
                key={n}
                className={styles.seg}
                data-n={n}
                data-on={n <= p.level ? "true" : "false"}
                style={{ "--i": n - 1, "--row": row } as React.CSSProperties}
              />
            ))}
          </span>
          <span className={styles.partLevel} data-top={p.level === 5 ? "true" : "false"}>
            {p.level}
            <span className={styles.srOnly}> of 5, {p.name}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
