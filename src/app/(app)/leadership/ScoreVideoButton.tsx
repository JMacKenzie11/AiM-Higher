"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/hooks/use-modal-focus";
import { RecapPlayer } from "@/app/(app)/dashboard/RecapPlayer";
import styles from "./latest-meeting.module.css";

// The latest meeting's score video as a cover you click (Jason,
// 2026-11-29). The card's slot is narrow, too small to watch in, so the
// click opens the video at phone height over the page, in the weekly
// recap's player (it goes back to the first frame when it ends). Close
// with the button, Escape or a click outside; focus returns here.
export function ScoreVideoButton({
  embedUrl,
  poster,
  label,
}: {
  embedUrl: string;
  poster: string | null;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => setMounted(true), []);
  useModalFocus({
    active: open && mounted,
    containerRef: overlay,
    initialFocusRef: close,
    onEscape: () => setOpen(false),
  });

  return (
    <>
      <button
        type="button"
        className={styles.videoButton}
        style={poster ? { backgroundImage: `url("${poster}")` } : undefined}
        onClick={() => setOpen(true)}
        aria-label={`Play ${label}`}
      >
        <span className={styles.playMark} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={22} height={22} fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
      </button>
      {open && mounted
        ? createPortal(
            <div
              ref={overlay}
              tabIndex={-1}
              className={styles.overlay}
              role="dialog"
              aria-modal="true"
              aria-label={label}
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpen(false);
              }}
            >
              <button ref={close} type="button" className={styles.closeButton} onClick={() => setOpen(false)} aria-label="Close the video">
                <svg viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
              <div className={styles.player}>
                <RecapPlayer src={embedUrl} poster={poster} />
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
