"use client";

import { useState } from "react";
import { AimeeAvatar } from "@/components/aimee/AimeeMark";
import { askAimee } from "@/lib/aimee/ask";
import styles from "./team-meeting.module.css";

// ASK AIMEE ABOUT THIS MEETING (Jason, 2026-12-03, the "written by
// Aimee" prototype). A question here opens Aimee's panel and asks it
// there, in a new panel conversation beside this page. She reads the
// meeting she is beside (page context, then read_meeting), and only as
// this person could see it.

const QUESTIONS = [
  "Who owns what from this meeting?",
  "What is still open from this meeting?",
  "What should we bring back next week?",
] as const;

export function AskAimeeCard() {
  const [text, setText] = useState("");
  return (
    <section className={`${styles.card} ${styles.side}`} aria-labelledby="ask-aimee">
      <div className={styles.askHead}>
        <AimeeAvatar size="header" />
        <h3 id="ask-aimee">Ask Aimee about this meeting</h3>
      </div>
      <div className={styles.askChips}>
        {QUESTIONS.map((q) => (
          <button key={q} type="button" className={styles.askChip} onClick={() => askAimee({ text: q, send: true })}>
            {q}
          </button>
        ))}
      </div>
      <form
        className={styles.askRow}
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          askAimee({ text, send: true });
          setText("");
        }}
      >
        <label htmlFor="ask-aimee-input" className={styles.srOnly}>
          Ask Aimee something else about this meeting
        </label>
        <input
          id="ask-aimee-input"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask something else"
          maxLength={500}
        />
        <button type="submit" disabled={!text.trim()}>
          Ask
        </button>
      </form>
    </section>
  );
}
