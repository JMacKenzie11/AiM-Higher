"use client";

import { setClientArchivedAction } from "@/lib/diagnostics/actions";
import { useDxAction } from "./useDxAction";
import styles from "./diagnostics.module.css";

// Archive or restore a client.
export function ArchiveButton({ id, archived }: { id: string; archived: boolean }) {
  const { pending, error, run } = useDxAction();
  return (
    <>
      <button type="button" className={`${styles.secondary} ${styles.small}`} disabled={pending} onClick={() => run(() => setClientArchivedAction(id, !archived))}>
        {archived ? "Restore" : "Archive"}
      </button>
      {error ? <span className={styles.error} role="alert">{error}</span> : null}
    </>
  );
}
