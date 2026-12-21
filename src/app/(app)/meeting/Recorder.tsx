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

type Phase = "idle" | "confirm" | "starting" | "recording" | "paused" | "stopping" | "transcribing" | "done" | "failed";

type Recorder = {
  canRecord: boolean;
  phase: Phase;
  message: string | null;
  elapsed: number;
  level: number;
  meetingId: string | null;
  ask: () => void;
  cancel: () => void;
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

  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const id = useRef<string | null>(null);
  const seq = useRef(0);
  const queue = useRef<{ seq: number; blob: Blob }[]>([]);
  const pumping = useRef<Promise<void> | null>(null);
  const audioCtx = useRef<AudioContext | null>(null);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);
  const clock = useRef<{ ran: number; since: number | null }>({ ran: 0, since: null });

  const busy = phase === "recording" || phase === "paused" || phase === "stopping";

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


  // ---- The clock and the level meter ------------------------------
  useEffect(() => {
    if (phase !== "recording" && phase !== "paused") return;
    const t = setInterval(() => {
      const c = clock.current;
      setElapsed(c.ran + (c.since ? Date.now() - c.since : 0));
    }, 1_000);
    return () => clearInterval(t);
  }, [phase]);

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

  const ask = useCallback(() => {
    setMessage(null);
    setPhase("confirm");
  }, []);
  const cancel = useCallback(() => setPhase("idle"), []);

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

    const mr = new MediaRecorder(media, { mimeType: mime, audioBitsPerSecond: 32_000 });
    mr.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      queue.current.push({ seq: seq.current++, blob: e.data });
      void pump();
    };
    mr.start(SLICE_MS);
    rec.current = mr;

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
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      wake.current = (await nav.wakeLock?.request("screen")) ?? null;
    } catch {
      /* not offered */
    }
    clock.current = { ran: 0, since: Date.now() };
    setElapsed(0);
    setPhase("recording");
  }, [pump]);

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
    await flush();
    const done = await finishRecording(id.current, seq.current).catch(() => null);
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

  const discard = useCallback(async () => {
    if (!id.current) return;
    const rid = id.current;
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
      await finishRecording(rid, seq.current).catch(() => null);
      id.current = null;
      setPhase("idle");
      return;
    }
    id.current = null;
    setMessage("The recording was deleted.");
    setPhase("idle");
  }, [releaseDevices]);

  // Unmounting (the meeting ended some other way): stop the microphone.
  useEffect(() => () => releaseDevices(), [releaseDevices]);

  const value: Recorder = {
    canRecord,
    phase,
    message,
    elapsed,
    level,
    meetingId,
    ask,
    cancel,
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
  const [agreed, setAgreed] = useState(false);
  if (!r || !r.canRecord) return null;

  if (r.phase === "confirm" || r.phase === "starting") {
    return (
      <div className={styles.recordPanel} role="group" aria-label="Record this meeting">
        <p className={styles.recordNote}>
          Tell everyone in the room that the meeting will be recorded and transcribed. AiMS HQ keeps the
          transcript and deletes the audio.
        </p>
        <label className={styles.recordAgree}>
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          Everyone here knows this meeting is being recorded
        </label>
        <div className={styles.recordButtons}>
          <button type="button" className={styles.navButton} onClick={r.cancel}>
            Cancel
          </button>
          <button
            type="button"
            className={styles.recordStart}
            disabled={!agreed || r.phase === "starting"}
            onClick={() => void r.start()}
          >
            {r.phase === "starting" ? "Starting…" : "Start recording"}
          </button>
        </div>
      </div>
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
      </span>
    );
  }

  return (
    <span className={styles.recordIdle}>
      {r.message ? <span className={styles.recordInfo} role="status">{r.message}</span> : null}
      <button type="button" className={styles.recordStartQuiet} onClick={r.ask}>
        <span className={styles.recordDot} aria-hidden="true" />
        Record
      </button>
    </span>
  );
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
