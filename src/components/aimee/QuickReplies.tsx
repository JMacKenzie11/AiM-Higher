"use client";

import { parseQuickReplies } from "@/lib/aimee/display-blocks";
import styles from "./DisplayBlocks.module.css";

// Short answers to Aimee's question, as buttons (lib/aimee/display-blocks.ts).
// They appear once the reply is finished and go once the person has said
// anything since, the same way an offer card settles.
export function QuickReplies({
  raw,
  streaming,
  settled,
  onReply,
}: {
  raw: string;
  streaming: boolean;
  settled: boolean;
  onReply?: (text: string) => void;
}) {
  if (streaming || settled || !onReply) return null;
  const replies = parseQuickReplies(raw);
  if (replies.length === 0) return null;
  return (
    <div className={styles.replies} data-testid="quick-replies">
      {replies.map((r) => (
        <button key={r} type="button" className={styles.reply} onClick={() => onReply(r)}>
          {r}
        </button>
      ))}
    </div>
  );
}
