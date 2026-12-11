"use client";

import { useState, useTransition } from "react";
import { saveMeetingHeadlineAction } from "@/lib/meeting/actions";
import { HEADLINE_MAX_CHARS } from "@/lib/meeting/headlines";
import { useTally } from "./Tally";
import styles from "./meeting.module.css";

// This week's headline for one functional area, written in the room.
// Saves when the field loses focus and something changed (the same
// way the autosave switch treats the measures grid), so there is no
// Save button to find on a shared screen. One filled in from the
// meeting's transcript says so until it is changed: saving makes it
// the person's (0292). With no functionId it is the week's Other
// headline (0347), news that belongs to no one area. Each area's save
// tells the step's tally whether its box now holds anything.
export function HeadlineField({
  functionId,
  functionTitle,
  weekEnding,
  initial,
  fromTranscript = false,
  placeholder = "What happened, what worked well, anything exciting coming this next week?",
}: {
  functionId: string | null;
  functionTitle: string;
  weekEnding: string;
  initial: string;
  fromTranscript?: boolean;
  placeholder?: string;
}) {
  const tally = useTally();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [marked, setMarked] = useState(fromTranscript);

  function save() {
    const next = value.trim();
    if (next === saved.trim()) return;
    setState(null);
    startTransition(async () => {
      const result = await saveMeetingHeadlineAction(functionId, weekEnding, next);
      if (result.ok) {
        setSaved(next);
        setMarked(false);
        // The tally counts areas; Other headlines is optional and not one.
        if (functionId) tally?.mark(functionId, next !== "");
        setState({ ok: true, text: "Saved" });
      } else {
        setState({ ok: false, text: result.message });
      }
    });
  }

  const id = `headline-${functionId ?? "other"}`;
  return (
    <div className={styles.headlineEdit}>
      <label htmlFor={id} className={styles.srOnly}>
        This week, {functionTitle}
      </label>
      <textarea
        id={id}
        className={styles.headlineInput}
        value={value}
        maxLength={HEADLINE_MAX_CHARS}
        rows={3}
        placeholder={placeholder}
        onChange={(e) => {
          setState(null);
          setValue(e.target.value);
        }}
        onBlur={save}
      />
      <p className={styles.headlineStatus} role={state?.ok === false ? "alert" : "status"} aria-live="polite">
        {pending ? "Saving" : state?.text ?? (marked ? "From the meeting’s transcript. Edit it to make it yours." : "")}
      </p>
    </div>
  );
}
