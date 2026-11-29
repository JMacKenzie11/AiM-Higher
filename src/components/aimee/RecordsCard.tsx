"use client";

import { parseRecords } from "@/lib/aimee/display-blocks";
import styles from "./DisplayBlocks.module.css";

// The records a reply talks about, as a small card (lib/aimee/display-blocks.ts).
// Shown once the block is complete, so lines do not jump in half-written.
export function RecordsCard({ raw, streaming }: { raw: string; streaming: boolean }) {
  const items = parseRecords(raw);
  if (items.length === 0) return null;
  // While streaming, the last line may still be arriving.
  const shown = streaming && !raw.endsWith("\n") ? items.slice(0, -1) : items;
  if (shown.length === 0) return null;
  return (
    <div className={styles.records} data-testid="records-card">
      {shown.map((r, i) => (
        <div key={`${r.name}-${i}`} className={styles.record}>
          <span className={styles.recordName}>{r.name}</span>
          <span className={`${styles.pill} ${styles[r.tone]}`}>{r.status}</span>
        </div>
      ))}
    </div>
  );
}
