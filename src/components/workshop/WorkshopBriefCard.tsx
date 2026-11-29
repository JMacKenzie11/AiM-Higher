"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { parseInitiateBrief } from "@/lib/workshop/phases";
import { confirmWorkshopBriefAction, workshopBriefStateAction } from "@/lib/workshop/actions";
import styles from "./WorkshopBriefCard.module.css";

// SOAR-In's Initiate brief, in the conversation (0332). Confirm saves it
// to the workshop design, read back from the saved message on the server;
// the page's Design brief card then shows it and Inquire starts from it.
export function WorkshopBriefCard({
  raw,
  streaming,
  conversationId,
  messageId,
}: {
  raw: string;
  streaming: boolean;
  conversationId: string;
  messageId: string | null;
}) {
  const router = useRouter();
  const brief = parseInitiateBrief(raw);
  const [state, setState] = useState<{ confirmed: boolean; canConfirm: boolean } | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!messageId || streaming) return;
    let live = true;
    workshopBriefStateAction({ conversationId, messageId })
      .then((s) => live && setState(s))
      .catch(() => live && setState(null));
    return () => {
      live = false;
    };
  }, [conversationId, messageId, streaming]);

  if (!brief) {
    return (
      <div className={styles.pending} role="status" aria-live="polite">
        {streaming ? "Writing your brief…" : "The brief did not come through this time. Ask SOAR-In to write it again."}
      </div>
    );
  }

  const confirm = () => {
    if (!messageId) return;
    setError(null);
    startTransition(async () => {
      const result = await confirmWorkshopBriefAction({ conversationId, messageId });
      if (result.ok) {
        setState({ confirmed: true, canConfirm: true });
        router.refresh();
      } else setError(result.message);
    });
  };

  const parts: Array<[string, string]> = [
    ["Why", brief.why],
    ["What", brief.what],
    ["Affirmative task", brief.affirmativeTask],
    ["Who", brief.who],
    ...(brief.context ? ([["Important context", brief.context]] as Array<[string, string]>) : []),
  ];
  return (
    <article className={styles.card} data-testid="workshop-brief-card">
      <p className={styles.eyebrow}>Initiate brief</p>
      <dl className={styles.parts}>
        {parts.map(([label, text]) => (
          <div key={label} className={label === "Affirmative task" ? styles.task : undefined}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {streaming ? null : (
        <div className={styles.footer}>
          {state?.confirmed ? (
            <p className={styles.saved} role="status">
              <strong>Confirmed.</strong> Saved to your workshop design. Inquire starts from it.
            </p>
          ) : state?.canConfirm ? (
            <button type="button" className={styles.primary} onClick={confirm} disabled={pending}>
              {pending ? "Saving…" : "Confirm this brief"}
            </button>
          ) : null}
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </article>
  );
}
