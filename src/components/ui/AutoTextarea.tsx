"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type TextareaHTMLAttributes } from "react";

// A textarea that is as tall as its text, so nothing is hidden behind a
// scrollbar the reader has to find. It fits on first paint, on every
// keystroke and when the width changes (a narrower box wraps more).
// `rows` stays the minimum height; the field can still be shrunk by
// deleting text. Same idea as the inline editor on the Foundation page.
export function AutoTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { onInput, style, ...rest } = props;
  const ref = useRef<HTMLTextAreaElement>(null);

  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    // +2 for the 1px borders: scrollHeight leaves them out.
    el.style.height = `${el.scrollHeight + 2}px`;
  }, []);

  useLayoutEffect(fit, [fit]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        fit();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  // A form reset empties the box without an input event, and the value
  // is restored after the event fires, so fit on the next frame.
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const onReset = () => requestAnimationFrame(fit);
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [fit]);

  return (
    <textarea
      ref={ref}
      {...rest}
      style={{ overflow: "hidden", resize: "none", ...style }}
      onInput={(e) => {
        fit();
        onInput?.(e);
      }}
    />
  );
}
