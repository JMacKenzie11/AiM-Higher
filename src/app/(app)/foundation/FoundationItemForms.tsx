"use client";

import { useActionState } from "react";
import {
  createFoundationItemAction,
  type Result,
} from "@/lib/foundation/actions";
import type { FoundationItem, FoundationItemKind } from "@/lib/types";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import guided from "@/components/ui/guided.module.css";
import styles from "./foundation.module.css";

const INITIAL: Result<FoundationItem> = { ok: false, message: "" };

// Reusable Add form for Core Values / Vision Milestones / Differentiators.
// Kind is passed as a hidden input so the same action handles all three.

export function AddFoundationItemForm({
  kind,
  addLabel,
  titleLabel = "Title",
  bodyLabel = "Body",
}: {
  kind: FoundationItemKind;
  addLabel: string;
  titleLabel?: string;
  bodyLabel?: string;
}) {
  const [state, formAction, pending] = useActionState<
    Result<FoundationItem>,
    FormData
  >(createFoundationItemAction, INITIAL);
  const errorMessage =
    state && "ok" in state && !state.ok && state.message ? state.message : null;

  return (
    <details className={styles.editDetails}>
      <summary className={styles.editSummary}>+ {addLabel}</summary>
      <form action={formAction} className={guided.steps}>
        <input type="hidden" name="kind" value={kind} />

        <div className={guided.step}>
          <label className={guided.stepLabel}>{titleLabel}</label>
          <input
            name="title"
            required
            className={styles.input}
            disabled={pending}
          />
        </div>
        <div className={guided.step}>
          <label className={guided.stepLabel}>{bodyLabel}</label>
          <AutoTextarea
            name="body"
            className={styles.textarea}
            rows={3}
            disabled={pending}
          />
        </div>

        {errorMessage ? (
          <p role="alert" className={styles.errorMessage}>
            {errorMessage}
          </p>
        ) : null}

        <div className={styles.submitRow}>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={pending}
          >
            {pending ? "Adding…" : addLabel}
          </button>
        </div>
      </form>
    </details>
  );
}
