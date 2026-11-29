"use client";

import { useActionState, useRef, useState } from "react";
import { addWorkshopTranscriptsAction, type TranscriptUploadState } from "@/lib/workshop/actions";
import styles from "./workshop.module.css";

// Add design-call transcripts: choose files or drop them on the box.
// The text is kept with the design; the files are not (0332).
export function TranscriptUpload({ designId, full }: { designId: string; full: boolean }) {
  const [state, action, pending] = useActionState<TranscriptUploadState, FormData>(addWorkshopTranscriptsAction, null);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const submitWith = (files: FileList) => {
    if (!input.current || !form.current || files.length === 0) return;
    const dt = new DataTransfer();
    for (const f of Array.from(files)) dt.items.add(f);
    input.current.files = dt.files;
    form.current.requestSubmit();
  };

  return (
    <form
      ref={form}
      action={action}
      className={styles.drop}
      data-over={over ? "true" : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!full) submitWith(e.dataTransfer.files);
      }}
    >
      <input type="hidden" name="design_id" value={designId} />
      <input
        ref={input}
        id="workshop-transcripts"
        type="file"
        name="transcripts"
        multiple
        accept=".docx,.txt,.vtt"
        hidden
        onChange={(e) => e.target.files && e.target.files.length > 0 && form.current?.requestSubmit()}
      />
      <div className={styles.dropRow}>
        <label htmlFor={full ? undefined : "workshop-transcripts"} className={styles.white} aria-disabled={full || pending}>
          <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
            <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
          </svg>
          {pending ? "Adding…" : "Add transcripts"}
        </label>
        <span className={styles.muted}>
          {full ? "Five is the most a workshop holds. Remove one to add another." : ".docx, .txt or .vtt, up to 4 MB each. Or drop them here."}
        </span>
      </div>
      {state ? (
        <p className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
