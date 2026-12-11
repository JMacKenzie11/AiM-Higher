"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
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
//
// The box is as tall as its text (Jason, 2026-12-11): on a shared
// screen the room must see the whole headline, and the line being
// typed, without scrolling inside a three-line box. It grows as it is
// typed in and when the card's width changes (the window, the two
// columns closing to one), and never shrinks below three lines.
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
  const box = useRef<HTMLTextAreaElement>(null);

  // Fit before paint, so the box never shows a scrollbar for a frame.
  useLayoutEffect(() => fitToText(box.current), [value]);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      // Only a change of width rewraps the text; our own height change
      // must not set this off again.
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitToText(el);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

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
        ref={box}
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

// The textarea's height, to the pixel, that shows all its text: its
// content (scrollHeight, measured at a collapsed height) plus its
// borders, since the box is border-box. rows={3} is the floor.
function fitToText(el: HTMLTextAreaElement | null) {
  if (!el) return;
  const borders = el.offsetHeight - el.clientHeight;
  // Collapsing it to measure shortens the page for an instant, which
  // can pull the window up near the foot of the page: hold it still,
  // instantly, or the page's smooth scrolling animates the jump back.
  const y = window.scrollY;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + borders}px`;
  if (window.scrollY !== y) window.scrollTo({ top: y, behavior: "instant" });
}
