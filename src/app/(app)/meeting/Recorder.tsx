"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  discardRecording,
  finishRecording,
  recordingChunkUrl,
  recordingHeartbeat,
  recordingStatus,
  startRecording,
} from "@/lib/recordings/actions";
import { RecordingTips } from "./RecordingTips";
import styles from "./meeting.module.css";

// RECORD THIS MEETING (Jason, 2026-12-21; migration 0353).
//
// The laptop running the meeting records the room. The audio goes up a
// minute at a time while the meeting runs, so a dropped connection or a
// closed tab loses a minute at most, not the meeting. Stop sends it to
// be transcribed; the transcript becomes a meeting on Meeting Summaries
// and the audio is deleted.
//
// The state lives here, in the meeting's layout, so moving between the
// agenda's steps never stops a recording. Ending the meeting stops it
// first (EndMeetingLink). Shown only to the people who may upload a
// transcript, and only when AssemblyAI is set up (layout.tsx).

type Phase = "idle" | "starting" | "recording" | "paused" | "stopping" | "transcribing" | "done" | "failed";

type Recorder = {
  canRecord: boolean;
  phase: Phase;
  message: string | null;
  elapsed: number;
  level: number;
  meetingId: string | null;
  // Set when a recording was cut short, once it is saved.
  notice: string | null;
  // Set while recording if audio is not being captured or saved.
  warning: string | null;
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => Promise<void>;
  discard: () => Promise<void>;
  // Recording or still uploading: leaving now would cut it short.
  busy: boolean;
};

const Ctx = createContext<Recorder | null>(null);

const SLICE_MS = 60_000;

function pickMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function RecorderProvider({ canRecord, children }: { canRecord: boolean; children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [meetingId, setMeetingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const id = useRef<string | null>(null);
  const seq = useRef(0);
  const queue = useRef<{ seq: number; blob: Blob }[]>([]);
  const pumping = useRef<Promise<void> | null>(null);
  const audioCtx = useRef<AudioContext | null>(null);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);
  const clock = useRef<{ ran: number; since: number | null }>({ ran: 0, since: null });
  // When the recorder last handed over a minute, and when one last
  // finished uploading: what tells a recording that has gone quiet
  // from one that is working.
  const stopRef = useRef<() => Promise<void>>(async () => {});
  const lastData = useRef(0);
  const lastUpload = useRef(0);
  const router = useRouter();

  const busy = phase === "recording" || phase === "paused" || phase === "stopping";
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;

  const releaseDevices = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void audioCtx.current?.close().catch(() => {});
    audioCtx.current = null;
    void wake.current?.release().catch(() => {});
    wake.current = null;
    setLevel(0);
  }, []);

  // ---- Uploading, one minute at a time, in order ----------------
  const pump = useCallback(() => {
    if (pumping.current) return pumping.current;
    pumping.current = (async () => {
      let wait = 2_000;
      while (queue.current.length && id.current) {
        const item = queue.current[0];
        try {
          const got = await recordingChunkUrl(id.current, item.seq);
          if (!got.ok) {
            // Stopped elsewhere, or not allowed: nothing more will save.
            // Say so and let go of the microphone, rather than record
            // into nothing.
            if (/stopped|not found|too long/i.test(got.message)) {
              queue.current = [];
              const mr = rec.current;
              if (mr && mr.state !== "inactive") {
                mr.ondataavailable = null;
                mr.stop();
              }
              rec.current = null;
              id.current = null;
              releaseDevices();
              setMessage(
                /too long/i.test(got.message)
                  ? "The recording reached its ten-hour limit and was sent to be transcribed."
                  : "This recording was stopped and sent to be transcribed. Record again to capture the rest."
              );
              setPhase("idle");
              break;
            }
            throw new Error(got.message);
          }
          const body = new FormData();
          body.append("cacheControl", "3600");
          body.append("", item.blob);
          const res = await fetch(got.url, { method: "PUT", body, headers: { "x-upsert": "true" } });
          if (!res.ok) throw new Error(`upload ${res.status}`);
          queue.current.shift();
          lastUpload.current = Date.now();
          wait = 2_000;
        } catch {
          // Offline or a blip: keep the minute and try again.
          await sleep(wait);
          wait = Math.min(wait * 2, 30_000);
        }
      }
    })().finally(() => {
      pumping.current = null;
    });
    return pumping.current;
  }, [releaseDevices]);


  // ---- Is it still hearing the room? ------------------------------
  // A recorder can stop without anyone touching it: the microphone is
  // unplugged, another app takes it, the computer sleeps, the internet
  // drops. The clock keeps counting through all of that, so say so.
  // Checked every second, and the moment the tab is looked at again.
  const check = useCallback(() => {
    // The live phase, not the one this was made in: the microphone's
    // own events call it from `start`, before the phase has changed.
    if (phaseRef.current !== "recording") {
      setWarning(null);
      return;
    }
    const now = Date.now();
    const tracks = stream.current?.getTracks() ?? [];
    let next: string | null = null;
    if (tracks.some((t) => t.readyState === "ended") || (rec.current && rec.current.state === "inactive")) {
      next = "The microphone has stopped. Check that it is connected, then Stop and start a new recording.";
    } else if (tracks.some((t) => t.muted)) {
      next = "The microphone is muted, or another app is using it. Nothing is being recorded.";
    } else if (now - lastData.current > 150_000) {
      next = "No audio has been captured for a few minutes. Is the computer asleep or the page frozen?";
    } else if (queue.current.length > 0 && now - lastUpload.current > 120_000) {
      next = "The recording isn't saving. Check the internet connection and keep this page open.";
    }
    setWarning(next);
  }, []);

  // ---- The clock and the level meter ------------------------------
  useEffect(() => {
    if (phase !== "recording" && phase !== "paused") return;
    const t = setInterval(() => {
      const c = clock.current;
      setElapsed(c.ran + (c.since ? Date.now() - c.since : 0));
      check();
    }, 1_000);
    const look = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
  }, [phase, check]);

  // ---- Keep the computer awake, for as long as the page is seen ----
  // The browser lets go of the wake lock whenever the tab is hidden, and
  // nobody touches the laptop during a meeting, so ask again when the
  // page comes back.
  const takeWake = useCallback(async () => {
    if (wake.current) return;
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void>; addEventListener?: (e: string, f: () => void) => void }> };
      };
      const lock = (await nav.wakeLock?.request("screen")) ?? null;
      if (!lock) return;
      lock.addEventListener?.("release", () => {
        if (wake.current === lock) wake.current = null;
      });
      wake.current = lock;
    } catch {
      /* not offered, or the page is hidden: tried again when it shows */
    }
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const again = () => {
      if (document.visibilityState === "visible") void takeWake();
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [phase, takeWake]);

  // ---- A pause sends no audio, so say it is still here -----------
  useEffect(() => {
    if (phase !== "paused" || !id.current) return;
    const rid = id.current;
    const t = setInterval(() => void recordingHeartbeat(rid).catch(() => null), 60_000);
    return () => clearInterval(t);
  }, [phase]);

  // ---- Leaving the page while it records --------------------------
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  // ---- Leaving Run meeting by a link inside the app ----------------
  // The warning above covers closing or reloading the tab. A link to
  // another page of the app unmounts this and, until now, quietly let go
  // of the microphone with nobody having pressed Stop. Ask first, and
  // stop and send the recording properly if they do leave.
  useEffect(() => {
    if (!busy) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download") || a.dataset.endsMeeting) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin) return;
      if (to.pathname === "/meeting" || to.pathname.startsWith("/meeting/")) return;
      e.preventDefault();
      e.stopPropagation();
      if (!window.confirm("A recording is running. Leaving Run meeting stops it and sends it to be transcribed. Leave and stop the recording?")) return;
      void stopRef.current().then(() => router.push(to.pathname + to.search + to.hash));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [busy, router]);

  // ---- Waiting for the transcript ---------------------------------
  useEffect(() => {
    if (phase !== "transcribing" || !id.current) return;
    let alive = true;
    const rid = id.current;
    (async () => {
      while (alive) {
        await sleep(15_000);
        if (!alive) return;
        const s = await recordingStatus(rid).catch(() => null);
        if (!s || !s.ok) continue;
        if (s.status === "done") {
          setMeetingId(s.meetingId);
          setNotice(s.notice);
          setPhase("done");
          return;
        }
        if (s.status === "failed") {
          setPhase("failed");
          setMessage("AssemblyAI couldn't transcribe this recording.");
          return;
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [phase]);


  const start = useCallback(async () => {
    const mime = pickMime();
    if (!mime) {
      setMessage("This browser can't record audio. Try Chrome, Edge or Safari.");
      setPhase("idle");
      return;
    }
    setPhase("starting");
    setMessage(null);
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      setMessage("AiMS HQ can't use the microphone. Allow it from the icon in the address bar, then try again.");
      setPhase("idle");
      return;
    }
    const started = await startRecording(mime).catch(() => ({ ok: false as const, message: "Couldn't start recording. Try again." }));
    if (!started.ok) {
      media.getTracks().forEach((t) => t.stop());
      setMessage(started.message);
      setPhase("idle");
      return;
    }
    id.current = started.id;
    seq.current = 0;
    queue.current = [];
    stream.current = media;
    setMeetingId(null);
    setNotice(null);
    setWarning(null);
    lastData.current = Date.now();
    lastUpload.current = Date.now();

    const mr = new MediaRecorder(media, { mimeType: mime, audioBitsPerSecond: 32_000 });
    mr.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      lastData.current = Date.now();
      queue.current.push({ seq: seq.current++, blob: e.data });
      void pump();
    };
    mr.start(SLICE_MS);
    rec.current = mr;
    // A microphone taken away, or taken by another app, says so here.
    for (const t of media.getAudioTracks()) {
      t.addEventListener("ended", () => setTimeout(check, 0));
      t.addEventListener("mute", () => setTimeout(check, 0));
      t.addEventListener("unmute", () => setTimeout(check, 0));
    }

    // The level meter: is it hearing the room?
    try {
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(media);
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      audioCtx.current = ctx;
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        if (audioCtx.current !== ctx) return;
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(Math.min(1, peak / 64));
        setTimeout(tick, 150);
      };
      tick();
    } catch {
      /* no meter; recording still works */
    }
    // Keep the laptop awake: a sleeping screen stops the microphone.
    await takeWake();
    clock.current = { ran: 0, since: Date.now() };
    setElapsed(0);
    setPhase("recording");
  }, [pump, check, takeWake]);

  const pause = useCallback(() => {
    if (rec.current?.state !== "recording") return;
    rec.current.pause();
    const c = clock.current;
    clock.current = { ran: c.ran + (c.since ? Date.now() - c.since : 0), since: null };
    setPhase("paused");
  }, []);

  const resume = useCallback(() => {
    if (rec.current?.state !== "paused") return;
    rec.current.resume();
    // A pause hands over no audio, so the health marks restart here:
    // otherwise a long pause reads as a recorder gone quiet.
    lastData.current = Date.now();
    lastUpload.current = Date.now();
    clock.current = { ...clock.current, since: Date.now() };
    setPhase("recording");
  }, []);

  // The recorder's last piece, then every piece uploaded.
  const flush = useCallback(async () => {
    const mr = rec.current;
    if (mr && mr.state !== "inactive") {
      await new Promise<void>((resolve) => {
        mr.addEventListener("stop", () => resolve(), { once: true });
        mr.stop();
      });
    }
    rec.current = null;
    releaseDevices();
    const deadline = Date.now() + 90_000;
    // Offline at the end: wait up to a minute and a half, then send
    // what arrived. A missing minute is skipped, not fatal.
    if (queue.current.length) await Promise.race([pump(), sleep(Math.max(0, deadline - Date.now()))]);
  }, [pump, releaseDevices]);

  const stop = useCallback(async () => {
    if (!id.current) return;
    setPhase("stopping");
    // The meeting's length is read now, before the last piece and the
    // upload drain, which can take up to a minute and a half.
    const c = clock.current;
    const elapsedMs = c.ran + (c.since ? Date.now() - c.since : 0);
    await flush();
    const done = await finishRecording(id.current, seq.current, elapsedMs).catch(() => null);
    if (!done || !done.ok) {
      // The cron finishes a recording left running, so it is not lost.
      setMessage("Couldn't send the recording to be transcribed. It will be sent within half an hour.");
      setPhase("transcribing");
      return;
    }
    if (done.status === "discarded") {
      setMessage("Nothing was recorded.");
      setPhase("idle");
      return;
    }
    setPhase("transcribing");
  }, [flush]);

  stopRef.current = stop;

  const discard = useCallback(async () => {
    if (!id.current) return;
    const rid = id.current;
    const c = clock.current;
    const elapsedMs = c.ran + (c.since ? Date.now() - c.since : 0);
    queue.current = [];
    const mr = rec.current;
    if (mr && mr.state !== "inactive") {
      mr.ondataavailable = null;
      mr.stop();
    }
    rec.current = null;
    releaseDevices();
    setPhase("stopping");
    // A minute already on its way lands before the delete, so the
    // delete takes it too.
    if (pumping.current) await pumping.current.catch(() => {});
    const out = await discardRecording(rid).catch(() => null);
    if (!out || !out.ok) {
      // Not deleted: say so plainly. It is then sent to be transcribed
      // (by the sweep, if not now), so it is never left half-kept.
      setMessage(
        `Couldn't delete the recording${out && !out.ok ? `: ${out.message}` : "."} It will be transcribed instead.`
      );
      await finishRecording(rid, seq.current, elapsedMs).catch(() => null);
      id.current = null;
      setPhase("idle");
      return;
    }
    id.current = null;
    setMessage("The recording was deleted.");
    setPhase("idle");
  }, [releaseDevices]);

  // Unmounting while it records (the browser's back button, a link the
  // click guard did not see): send what was recorded rather than let go
  // of the microphone and leave the sweep to find it half an hour on.
  // Otherwise just stop the microphone.
  useEffect(
    () => () => {
      if (id.current && rec.current && phaseRef.current === "recording") void stopRef.current();
      else releaseDevices();
    },
    [releaseDevices]
  );

  const value: Recorder = {
    canRecord,
    phase,
    message,
    elapsed,
    level,
    meetingId,
    notice,
    warning,
    start,
    pause,
    resume,
    stop,
    discard,
    busy,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function useRecorder(): Recorder | null {
  return useContext(Ctx);
}

function mmss(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

// The control in the agenda bar: a Record button, then the red bar
// while it records.
export function RecordControl() {
  const r = useRecorder();
  if (!r || !r.canRecord) return null;

  // No confirmation step: everyone at the meeting knows it is recorded
  // (Jason, 2026-12-21). Record starts it at once.
  if (r.phase === "starting") {
    return (
      <span className={styles.recordInfo} role="status">
        Starting…
      </span>
    );
  }

  if (r.phase === "recording" || r.phase === "paused" || r.phase === "stopping") {
    return (
      <div className={styles.recordBar} data-paused={r.phase === "paused" ? "true" : undefined} role="status">
        <span className={styles.recordDot} aria-hidden="true" />
        <span className={styles.recordLabel}>
          {r.phase === "paused" ? "Paused" : r.phase === "stopping" ? "Saving…" : "Recording"} {mmss(r.elapsed)}
        </span>
        <span className={styles.recordLevel} aria-hidden="true">
          <span style={{ transform: `scaleX(${r.phase === "recording" ? Math.max(0.04, r.level) : 0.04})` }} />
        </span>
        {r.warning && r.phase === "recording" ? (
          <span className={styles.recordWarn} role="alert">
            {r.warning}
          </span>
        ) : null}
        {r.phase === "recording" ? (
          <button type="button" className={styles.recordButton} onClick={r.pause}>
            Pause
          </button>
        ) : null}
        {r.phase === "paused" ? (
          <button type="button" className={styles.recordButton} onClick={r.resume}>
            Resume
          </button>
        ) : null}
        {r.phase !== "stopping" ? (
          <>
            <button type="button" className={styles.recordButton} onClick={() => void r.stop()}>
              Stop
            </button>
            <button
              type="button"
              className={styles.recordDiscard}
              onClick={() => {
                if (window.confirm("Delete this recording? Nothing will be transcribed.")) void r.discard();
              }}
            >
              Discard
            </button>
          </>
        ) : null}
      </div>
    );
  }

  if (r.phase === "transcribing") {
    return (
      <span className={styles.recordInfo} role="status">
        Transcribing… {r.message ?? "You can leave this page. The summary will be on Meeting Summaries in a few minutes."}
      </span>
    );
  }
  if (r.phase === "done") {
    return (
      <span className={styles.recordInfo} role="status">
        Transcribed. The summary is on its way to{" "}
        <Link href={r.meetingId ? `/leadership/meetings/${r.meetingId}` : "/leadership"}>Meeting Summaries</Link>.
        {r.notice ? <strong className={styles.recordNotice}> {r.notice}</strong> : null}
      </span>
    );
  }

  return (
    <span className={styles.recordIdle}>
      {r.message ? <span className={styles.recordInfo} role="status">{r.message}</span> : null}
      <RecordingTips />
      <button type="button" className={styles.recordStartQuiet} onClick={() => void r.start()}>
        <span className={styles.recordDot} aria-hidden="true" />
        Record
      </button>
    </span>
  );
}

// The meeting timer, for people who cannot record. For those who can,
// the recording bar's clock is the counter instead: it starts when
// recording starts (Jason, 2026-12-21), and a second clock beside it
// counting from when the page opened only confused.
export function TimerUnlessRecordable({ children }: { children: ReactNode }) {
  const r = useRecorder();
  if (r?.canRecord) return null;
  return <>{children}</>;
}

// End the meeting: a recording is stopped and sent first, so it is not
// cut off by leaving the page.
export function EndMeetingLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  const r = useRecorder();
  const router = useRouter();
  const [ending, setEnding] = useState(false);
  return (
    <Link
      href={href}
      className={className}
      aria-disabled={ending || undefined}
      data-ends-meeting="true"
      onClick={async (e) => {
        if (!r?.busy) return;
        e.preventDefault();
        if (ending) return;
        setEnding(true);
        await r.stop();
        router.push(href);
      }}
    >
      {ending ? "Saving the recording…" : children}
    </Link>
  );
}
