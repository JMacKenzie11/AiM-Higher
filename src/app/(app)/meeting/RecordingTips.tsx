"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/hooks/use-modal-focus";
import styles from "./RecordingTips.module.css";

// The ⓘ beside Record: a window of plain advice on getting a good
// recording and, through it, a good analysis (Jason, 2026-12-22).
//
// The advice only helps if it is read before the meeting, so it sits
// beside the button rather than in the help widget. The wording is
// the same as docs/help/meeting.md's "Getting a good recording", and
// the two are changed together.

function InfoIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="7.6" r="0.6" fill="currentColor" />
    </svg>
  );
}

export function RecordingTips() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // document.body is not there on the server.
  useEffect(() => {
    setMounted(true);
  }, []);

  useModalFocus({
    active: open && mounted,
    containerRef: dialogRef,
    initialFocusRef: closeRef,
    onEscape: () => setOpen(false),
  });

  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen(true)}
        aria-label="Tips for a good recording"
        aria-haspopup="dialog"
      >
        <InfoIcon />
      </button>
      {open && mounted
        ? createPortal(
            <div
              ref={dialogRef}
              tabIndex={-1}
              className={styles.overlay}
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpen(false);
              }}
            >
              <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="recording-tips-title">
                <div className={styles.side}>
                  <p className={styles.eyebrow}>
                    <span className={styles.dot} aria-hidden="true" />
                    Recording tips
                  </p>
                  <h2 id="recording-tips-title" className={styles.title}>
                    Getting a good recording
                  </h2>
                  <span className={styles.rule} aria-hidden="true" />
                  <p className={styles.intro}>A few small things make the transcript, and the analysis built from it, much better.</p>
                  <div className={styles.privacy}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      {/* brand-exempt: icon glyph, drawn shape of a lock, copy or microphone */}
                      <rect x="5" y="11" width="14" height="9" rx="2" />
                      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                    </svg>
                    <p>
                      <b>The audio isn&apos;t kept.</b> AiMS-HQ keeps the transcript and deletes the recording.
                    </p>
                  </div>
                </div>

                <div className={styles.body}>
                  <button ref={closeRef} type="button" className={styles.close} onClick={() => setOpen(false)} aria-label="Close">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>

                  <div className={styles.columns}>
                    <section>
                      <h3 className={styles.heading}>
                        <span className={styles.num}>1</span>Before you start
                      </h3>
                      <ul className={styles.tips}>
                        <li>
                          <b>Do Check-in first.</b> AiMS-HQ uses the people checked in to work out how many voices to expect and to put names on who said what.
                        </li>
                        <li>
                          <b>Put the laptop (or your mic) in the middle of the table,</b> within earshot of everyone.
                        </li>
                        <li>
                          <b>Plug in, and pick a quiet room.</b> Shut the door and silence phones. Fans and music near the mic make speech harder to pick out.
                        </li>
                      </ul>
                    </section>
                    <section>
                      <h3 className={styles.heading}>
                        <span className={styles.num}>2</span>During the meeting
                      </h3>
                      <ul className={styles.tips}>
                        <li>
                          <b>Take turns.</b> People talking over each other is what most often muddles who said what.
                        </li>
                        <li>
                          <b>Use names.</b> &ldquo;Darlene, is that done?&rdquo; helps match voices to names.
                        </li>
                        <li>
                          <b>Say commitments out loud, in full:</b> who, what, and by when.
                        </li>
                        <li>
                          <b>Pause for anything off the record.</b> Press Pause, and Resume when you&apos;re back.
                        </li>
                        <li>
                          <b>Keep this page open until you end the meeting.</b> Closing the tab cuts the recording off, and so does the computer going to sleep.
                        </li>
                      </ul>
                    </section>
                  </div>

                  <div className={styles.callout}>
                    <span className={styles.micDisc} aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        {/* brand-exempt: icon glyph, drawn shape of a lock, copy or microphone */}
                        <rect x="9" y="3" width="6" height="11" rx="3" />
                        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
                      </svg>
                    </span>
                    <p>
                      <b>Got a USB conference mic? Use it.</b> Plug it in and check it&apos;s the input your computer is using (on a Mac: System Settings, Sound, Input). It makes a clear difference in bigger rooms.
                    </p>
                  </div>

                  <section>
                    <h3 className={styles.heading}>
                      <span className={styles.num}>3</span>When you finish
                    </h3>
                    <div className={styles.columns}>
                      <ul className={styles.tips}>
                        <li>
                          Press <b>Stop</b>, or <b>End the meeting</b>. You can leave the page once it says it&apos;s transcribing.
                        </li>
                      </ul>
                      <ul className={styles.tips}>
                        <li>The transcript is usually ready in a few minutes. The meeting analysis follows once it&apos;s in.</li>
                      </ul>
                    </div>
                  </section>

                  <div className={styles.actions}>
                    <button type="button" className={styles.ok} onClick={() => setOpen(false)}>
                      Got it
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
