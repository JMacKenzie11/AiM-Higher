// What a recording's transcript looks like, and the words AssemblyAI
// is told to listen for. Pure, so both are tested without a network.

import type { Utterance } from "./assemblyai";

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(h)}:${two(m)}:${two(sec)}`;
}

// One line per turn: "[00:01:23] Speaker A: what they said". AssemblyAI
// names speakers by letter, never by name; the analysis works out who
// is who (transcripts/speakers.ts), as it does for Otter's "Speaker 1".
// With no speaker turns (a very short or silent recording) the plain
// text is used, so nothing said is lost.
export function transcriptText(utterances: readonly Utterance[], plain: string): string {
  const lines = utterances
    .map((u) => ({ ...u, text: u.text.trim() }))
    .filter((u) => u.text)
    .map((u) => `[${clock(u.start)}] Speaker ${u.speaker}: ${u.text}`);
  if (lines.length) return lines.join("\n");
  return plain.trim();
}

// Names and words the company uses, for AssemblyAI's keyterms_prompt:
// the people, the company's name and its spellings list (0237). At
// most 6 words a term and 1000 terms (AssemblyAI's limits); each kept
// once, first spelling wins.
export function keyterms(input: { people: readonly string[]; companyName: string | null; spellings: readonly string[] }): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [input.companyName ?? "", ...input.people, ...input.spellings]) {
    const term = raw.replace(/\s+/g, " ").trim();
    if (term.length < 2 || term.length > 100) continue;
    if (term.split(" ").length > 6) continue;
    const k = term.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(term);
    if (out.length >= 1000) break;
  }
  return out;
}

// The name of the n-th minute of audio in the bucket, zero-padded so a
// listing sorts in recording order.
export function chunkPath(companyId: string, recordingId: string, seq: number): string {
  return `${companyId}/${recordingId}/${String(seq).padStart(4, "0")}`;
}

// What the sweep (the transcripts cron, every 15 minutes) should do with a recording, by its state
// and how long since it last changed. Pure; the cron does it.
export type SweepRow = {
  status: string;
  provider_id: string | null;
  chunk_count: number;
  attempts: number;
  audio_deleted: boolean;
  updated_at: string;
};

export type SweepAction = "finish" | "discard" | "submit" | "poll" | "retry-save" | "fail" | "delete-audio" | null;

const MIN = 60_000;
export const MAX_SUBMIT_ATTEMPTS = 3;

export function sweepAction(row: SweepRow, now: number): SweepAction {
  const idle = now - Date.parse(row.updated_at);
  switch (row.status) {
    case "recording":
      // No minute of audio for 30 minutes: the tab closed or the
      // laptop slept. Transcribe what arrived.
      if (idle < 30 * MIN) return null;
      return row.chunk_count > 0 ? "finish" : "discard";
    case "transcribing":
      if (row.provider_id) return "poll";
      if (idle < 5 * MIN) return null;
      return row.attempts >= MAX_SUBMIT_ATTEMPTS ? "fail" : "submit";
    case "saving":
      return idle >= 15 * MIN ? "retry-save" : null;
    case "failed":
      return !row.audio_deleted && idle >= 7 * 24 * 60 * MIN ? "delete-audio" : null;
    case "done":
    case "discarded":
      return row.audio_deleted ? null : "delete-audio";
    default:
      return null;
  }
}

// ---- When a recording ended early -------------------------------------------

// How a recording ended, as stored on the row (0354).
export type EndedBy = "stop" | "sweep" | "replaced";

export type CutShort = {
  endedBy: EndedBy | null;
  // The page's clock at Stop. Null when the page never said.
  expectedMs: number | null;
  // What AssemblyAI heard. Null until it has.
  audioMs: number | null;
  // Minutes of audio that never arrived.
  missingChunks: number;
};

// A recording is short when it heard under nine tenths of what the
// clock ran, and the difference is at least two minutes: a few seconds
// at the ends is just where the recorder started and stopped.
const MINUTE = 60_000;
const SHORT_RATIO = 0.9;
const SHORT_BY_MS = 2 * MINUTE;

function minutes(ms: number): number {
  return Math.max(1, Math.round(ms / MINUTE));
}

// What to tell the people reading a recorded meeting, or null when the
// recording ran to its end. Plain words: the reader is deciding whether
// to trust the summary.
export function cutShortNotice(c: CutShort): string | null {
  const heard = c.audioMs != null ? `about ${minutes(c.audioMs)} minutes in` : "partway through";
  if (c.endedBy === "sweep") {
    return `The recording stopped picking up audio ${heard}, and nobody pressed Stop. Anything said after that is not in this transcript or summary.`;
  }
  if (c.endedBy === "replaced") {
    return `The recording stopped picking up audio ${heard}, and another screen then started its own. Anything said after that is not in this transcript or summary.`;
  }
  if (c.expectedMs != null && c.audioMs != null && c.audioMs < c.expectedMs * SHORT_RATIO && c.expectedMs - c.audioMs >= SHORT_BY_MS) {
    return `Only ${minutes(c.audioMs)} of this meeting's ${minutes(c.expectedMs)} minutes were recorded. What was said in the rest is not in this transcript or summary.`;
  }
  if (c.missingChunks > 0) {
    return `${c.missingChunks === 1 ? "A minute" : `${c.missingChunks} minutes`} of the recording never arrived (the connection dropped), so some of what was said is missing from this transcript.`;
  }
  return null;
}
