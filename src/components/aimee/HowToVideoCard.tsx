"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/hooks/use-modal-focus";
import styles from "./HowToVideoCard.module.css";

// A how-to video above Aimee's reply (lib/how-to/videos.ts; Jason,
// 2026-12-07). Our own card, not Vimeo's thumbnail: navy, the title and
// the length. Pressing it opens the video in a modal that starts
// playing; Escape, the close button or a click outside closes it, and
// focus goes back to the card.
//
// The video is looked up as the person (/api/how-to-videos): a block
// naming a task with no video, or one not for their role, shows nothing.

type Video = { task_key: string; title: string; duration_seconds: number; embed_url: string };

const cache = new Map<string, Promise<Video | null>>();

function loadVideo(taskKey: string): Promise<Video | null> {
  let p = cache.get(taskKey);
  if (!p) {
    p = fetch(`/api/how-to-videos?task=${encodeURIComponent(taskKey)}`)
      .then((r) => (r.ok ? r.json() : { video: null }))
      .then((j: { video: Video | null }) => j.video)
      .catch(() => null);
    cache.set(taskKey, p);
  }
  return p;
}

function lengthLabel(seconds: number): string {
  if (seconds >= 55) return "1 min";
  return `${Math.max(5, Math.round(seconds / 5) * 5)} sec`;
}

export function HowToVideoCard({ taskKey }: { taskKey: string }) {
  const [video, setVideo] = useState<Video | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void loadVideo(taskKey).then((v) => {
      if (live) setVideo(v);
    });
    return () => {
      live = false;
    };
  }, [taskKey]);

  if (!video) return null;
  return (
    <>
      <button
        type="button"
        className={styles.card}
        onClick={() => setOpen(true)}
        data-testid="how-to-video-card"
        aria-label={`Watch: ${video.title}, ${lengthLabel(video.duration_seconds)}`}
      >
        <span className={styles.play} aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
          </svg>
        </span>
        <span className={styles.text}>
          <span className={styles.eyebrow}>Watch how</span>
          <span className={styles.title}>{video.title}</span>
        </span>
        <span className={styles.length}>{lengthLabel(video.duration_seconds)}</span>
      </button>
      {open ? <VideoModal video={video} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function VideoModal({ video, onClose }: { video: Video; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useModalFocus({ active: mounted, containerRef: ref, initialFocusRef: closeRef, onEscape: onClose });
  // ESCAPE STILL CLOSES IT AFTER A CLICK ON THE VIDEO. The player is
  // Vimeo's page, so once it has focus our keys never hear Escape. A
  // click there (to pause, say) takes focus away from this window: we
  // take it back, and the click has already done its job. Tabbing in
  // is left alone, so a keyboard user can reach the player's controls
  // and Shift+Tab back out.
  useEffect(() => {
    if (!mounted) return;
    let lastTab = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") lastTab = Date.now();
    };
    const onBlur = () => {
      window.setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement && Date.now() - lastTab > 500) ref.current?.focus();
      }, 0);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [mounted]);
  if (!mounted) return null;
  return createPortal(
    <div
      ref={ref}
      tabIndex={-1}
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={video.title}
      data-testid="how-to-video-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={styles.dialog}>
        <div className={styles.dialogHead}>
          <span className={styles.dialogTitle}>{video.title}</span>
          <button ref={closeRef} type="button" className={styles.close} onClick={onClose} aria-label="Close video">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className={styles.frame}>
          {/* A tab stop of its own: the modal's focus trap counts only
              elements it can name, and the player's controls are in here. */}
          <iframe
            tabIndex={0}
            src={video.embed_url}
            title={video.title}
            allow="autoplay; fullscreen; picture-in-picture"
            allowFullScreen
          />
        </div>
      </div>
    </div>,
    document.body
  );
}
