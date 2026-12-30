import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveTranscriptText } from "@/lib/transcripts/save-text";
import { checkedInPeople, expectedSpeakers } from "@/lib/transcripts/check-in";
import { ymdIn } from "@/lib/transcripts/upload";
import { fridayOf } from "@/lib/dates";
import { deleteTranscript, getTranscript, submitTranscript, uploadAudio } from "./assemblyai";
import { MAX_SUBMIT_ATTEMPTS, chunkPath, cutShortNotice, keyterms, sweepAction, transcriptText, type EndedBy, type SweepRow } from "./format";

// A RECORDED MEETING, from the last minute of audio to a meeting of the
// company (Jason, 2026-12-21; migration 0353).
//
//   recording     the browser is uploading a minute of audio at a time
//   transcribing  stopped; the audio is joined and sent to AssemblyAI
//   saving        AssemblyAI is done; the transcript is being saved
//   done          a meeting, analysed like an upload; audio deleted
//   failed        AssemblyAI could not transcribe it (audio kept 7 days)
//   discarded     stopped with Discard, or nothing was ever uploaded
//
// Three things move a recording on, and any of them may: AssemblyAI's
// "done" call (api/recordings/assemblyai), the page asking while it
// shows "Transcribing" (actions.ts), and the transcripts cron's sweep.
// Each step claims its row with a conditional update first, so two of
// them arriving together do the work once.
//
// Every function takes the service-role client for the instance the
// recording lives in. Callers have checked who may.

export const BUCKET = "meeting-recordings";
export const WEBHOOK_HEADER = "X-AiMS-Recording-Token";

export type RecordingRow = {
  id: string;
  company_id: string;
  status: string;
  mime_type: string;
  chunk_count: number;
  webhook_base: string | null;
  webhook_token_hash: string | null;
  provider_id: string | null;
  attempts: number;
  meeting_id: string | null;
  audio_deleted: boolean;
  started_at: string;
  updated_at: string;
  ended_by: EndedBy | null;
  expected_ms: number | null;
  audio_ms: number | null;
  missing_chunks: number;
};

const COLUMNS =
  "id, company_id, status, mime_type, chunk_count, webhook_base, webhook_token_hash, provider_id, attempts, meeting_id, audio_deleted, started_at, updated_at, ended_by, expected_ms, audio_ms, missing_chunks";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function tokenMatches(token: string, hash: string | null): boolean {
  if (!hash || !token) return false;
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function loadRecording(admin: SupabaseClient, id: string): Promise<RecordingRow | null> {
  const { data } = await admin.from("meeting_recordings").select(COLUMNS).eq("id", id).maybeSingle<RecordingRow>();
  return data ?? null;
}

// Move a row from one status to another only if it is still in the
// first. True when this caller won it.
async function claim(
  admin: SupabaseClient,
  id: string,
  from: string,
  patch: Record<string, unknown>
): Promise<boolean> {
  const { data } = await admin
    .from("meeting_recordings")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", from)
    .select("id");
  return (data?.length ?? 0) > 0;
}

async function setFields(admin: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  await admin
    .from("meeting_recordings")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
}

// ---- Stopping ---------------------------------------------------------------

// How it ended, kept on the row (0354): a person (with the page's clock,
// the length the meeting was meant to have), the sweep, or another
// screen starting its own. So a recording that stops short says so, and
// says how.
export type StopHow = { endedBy: EndedBy; expectedMs?: number | null };

// The recording is stopped: no more audio will come. Nothing uploaded
// means nothing to transcribe.
export async function stopRecording(
  admin: SupabaseClient,
  rec: RecordingRow,
  chunkCount: number,
  how: StopHow
): Promise<"transcribing" | "discarded" | null> {
  const count = Math.max(rec.chunk_count, chunkCount);
  if (count === 0) {
    return (await claim(admin, rec.id, "recording", { status: "discarded", finished_at: new Date().toISOString(), ended_by: how.endedBy }))
      ? "discarded"
      : null;
  }
  const won = await claim(admin, rec.id, "recording", {
    status: "transcribing",
    chunk_count: count,
    finished_at: new Date().toISOString(),
    ended_by: how.endedBy,
    expected_ms: how.expectedMs != null && how.expectedMs >= 0 ? Math.round(how.expectedMs) : null,
  });
  return won ? "transcribing" : null;
}

// ---- Submitting -------------------------------------------------------------

// Join the minutes into one file, hand it to AssemblyAI and ask for a
// transcript. A failure counts an attempt and leaves the row
// transcribing, for the sweep to try again.
export async function submitRecording(admin: SupabaseClient, id: string): Promise<void> {
  const rec = await loadRecording(admin, id);
  if (!rec || rec.status !== "transcribing" || rec.provider_id) return;
  // Count the attempt first, so a crash part-way still counts.
  await setFields(admin, id, { attempts: rec.attempts + 1 });
  try {
    // The minutes that arrived. A minute the browser never managed to
    // upload is not listed, and is skipped rather than failing the
    // meeting. Any error reading one that IS there fails this attempt,
    // so the sweep tries again and nothing said is dropped.
    const folder = `${rec.company_id}/${rec.id}`;
    const { data: listed, error: listError } = await admin.storage.from(BUCKET).list(folder, { limit: 1000 });
    if (listError) throw new Error(`storage list: ${listError.message}`);
    const present = new Set((listed ?? []).map((o) => o.name));
    const seqs = Array.from({ length: rec.chunk_count }, (_, i) => i).filter((i) =>
      present.has(chunkPath(rec.company_id, rec.id, i).slice(folder.length + 1))
    );
    // Minutes that never arrived, kept so the meeting can say so.
    await setFields(admin, id, { missing_chunks: Math.max(0, rec.chunk_count - seqs.length) });
    // The first minute carries the file's header; without it the rest
    // cannot be played.
    if (!seqs.includes(0)) throw new Error("the first minute of audio is missing");
    const pieces: Uint8Array[] = [];
    // A few at a time: an hour is sixty pieces of about 250 KB.
    for (let start = 0; start < seqs.length; start += 8) {
      const batch = await Promise.all(
        seqs.slice(start, start + 8).map(async (seq) => {
          const { data, error } = await admin.storage.from(BUCKET).download(chunkPath(rec.company_id, rec.id, seq));
          if (error || !data) throw new Error(`storage download ${seq}: ${error?.message ?? "empty"}`);
          return new Uint8Array(await data.arrayBuffer());
        })
      );
      pieces.push(...batch);
    }
    const total = pieces.reduce((n, p) => n + p.length, 0);
    const audio = new Uint8Array(total);
    let at = 0;
    for (const p of pieces) {
      audio.set(p, at);
      at += p.length;
    }

    const terms = await companyKeyterms(admin, rec.company_id);
    // The people ticked at Check-in that week (Jason, 2026-12-21): how
    // many voices AssemblyAI should listen for.
    const speakers = expectedSpeakers((await checkedInPeople(admin, rec.company_id, await weekOf(admin, rec))).length);
    const audioUrl = await uploadAudio(audio);

    // A fresh one-off value for AssemblyAI's call back, when this
    // instance can be reached (not a laptop).
    let webhook: { url: string; headerName: string; headerValue: string } | undefined;
    if (rec.webhook_base) {
      const token = randomBytes(24).toString("base64url");
      webhook = {
        url: `${rec.webhook_base}/api/recordings/assemblyai?r=${rec.id}`,
        headerName: WEBHOOK_HEADER,
        headerValue: token,
      };
      await setFields(admin, id, { webhook_token_hash: hashToken(token) });
    }
    const providerId = await submitTranscript({ audioUrl, keyterms: terms, speakers, webhook });
    await setFields(admin, id, { provider_id: providerId, error: null });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[recordings] submit failed for ${id}:`, err);
    await setFields(admin, id, { error: message.slice(0, 500) });
  }
}

// The Friday ending the week the recording started in, in the
// company's timezone: the week Check-in's ticks are kept under.
async function weekOf(admin: SupabaseClient, rec: RecordingRow): Promise<string> {
  const { data } = await admin
    .from("companies")
    .select("timezone")
    .eq("id", rec.company_id)
    .maybeSingle<{ timezone: string | null }>();
  return fridayOf(ymdIn(new Date(rec.started_at), data?.timezone || "UTC"));
}

async function companyKeyterms(admin: SupabaseClient, companyId: string): Promise<string[]> {
  const [{ data: company }, { data: people }, { data: spellings }] = await Promise.all([
    admin.from("companies").select("name").eq("id", companyId).maybeSingle<{ name: string | null }>(),
    admin.from("profiles").select("full_name").eq("company_id", companyId).limit(500),
    admin.from("company_spellings").select("spelling").eq("company_id", companyId).limit(500),
  ]);
  return keyterms({
    companyName: company?.name ?? null,
    people: (people ?? []).map((p: { full_name: string | null }) => p.full_name ?? "").filter(Boolean),
    spellings: (spellings ?? []).map((s: { spelling: string }) => s.spelling),
  });
}

// ---- Completing -------------------------------------------------------------

// Ask AssemblyAI how the transcript is doing and, when it is done, save
// it as a meeting. Returns the recording's status afterwards.
export async function advanceRecording(admin: SupabaseClient, id: string): Promise<string> {
  const rec = await loadRecording(admin, id);
  if (!rec) return "missing";
  if (rec.status !== "transcribing" || !rec.provider_id) return rec.status;

  const result = await getTranscript(rec.provider_id);
  if (result.status === "queued" || result.status === "processing") return "transcribing";
  if (result.status === "error") {
    await claim(admin, id, "transcribing", { status: "failed", error: result.error.slice(0, 500) });
    return "failed";
  }

  if (result.status !== "completed") return "transcribing";
  // Only one caller saves it.
  if (!(await claim(admin, id, "transcribing", { status: "saving", audio_ms: result.audioMs }))) return (await loadRecording(admin, id))?.status ?? "missing";

  const text = transcriptText(result.utterances, result.text);
  if (!text) {
    await setFields(admin, id, { status: "failed", error: "Nothing was heard in the recording." });
    await removeAudio(admin, rec);
    return "failed";
  }

  const { data: company } = await admin
    .from("companies")
    .select("timezone")
    .eq("id", rec.company_id)
    .maybeSingle<{ timezone: string | null }>();
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: company?.timezone || "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(rec.started_at));

  const saved = await saveTranscriptText(admin, {
    companyId: rec.company_id,
    kind: "team",
    text,
    title: `Weekly meeting, ${day}`,
    fileName: "Recorded in AiMS HQ",
    providerFileId: () => `recording:${rec.id}`,
    heldAt: rec.started_at,
  });
  if (!saved.ok && saved.reason === "error") {
    // Back to transcribing: the sweep tries the save again.
    console.error(`[recordings] save failed for ${id}:`, saved.message);
    await setFields(admin, id, { status: "transcribing", error: (saved.message ?? "save failed").slice(0, 500) });
    return "transcribing";
  }
  let meetingId: string | null = saved.ok ? saved.id : null;
  if (!saved.ok) {
    // Already saved (a second caller, or a retried save): find it.
    // meetings-kind: only the id of this recording's own meeting is read.
    const { data } = await admin
      .from("meetings")
      .select("id")
      .eq("company_id", rec.company_id)
      .eq("provider_file_id", `recording:${rec.id}`)
      .maybeSingle<{ id: string }>();
    meetingId = data?.id ?? null;
  }
  await setFields(admin, id, { status: "done", meeting_id: meetingId, error: null });
  await removeAudio(admin, { ...rec, status: "done" });
  return "done";
}

// ---- Deleting the audio -----------------------------------------------------

// The minutes in the bucket, and the transcript and audio at
// AssemblyAI. The transcript text is kept, in the meeting.
export async function removeAudio(admin: SupabaseClient, rec: RecordingRow): Promise<void> {
  try {
    const paths = Array.from({ length: rec.chunk_count }, (_, i) => chunkPath(rec.company_id, rec.id, i));
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await admin.storage.from(BUCKET).remove(paths.slice(i, i + 100));
      if (error) throw new Error(`storage: ${error.message}`);
    }
    if (rec.provider_id) await deleteTranscript(rec.provider_id);
    await setFields(admin, rec.id, { audio_deleted: true });
  } catch (err) {
    // The sweep tries again.
    console.error(`[recordings] deleting audio failed for ${rec.id}:`, err);
  }
}

// ---- The sweep ------------------------------------------------------------

// Run by the transcripts cron for each instance: finish recordings
// whose page went away, retry what failed part-way, ask AssemblyAI
// about any it has not called back for, and delete audio that should
// be gone.
export async function sweepRecordings(admin: SupabaseClient): Promise<{ looked: number; moved: number }> {
  const { data } = await admin
    .from("meeting_recordings")
    .select(COLUMNS)
    .or("status.in.(recording,transcribing,saving),audio_deleted.eq.false")
    .order("updated_at", { ascending: true })
    .limit(50);
  const rows = (data ?? []) as RecordingRow[];
  let moved = 0;
  const now = Date.now();
  for (const rec of rows) {
    const action = sweepAction(rec as SweepRow, now);
    if (!action) continue;
    try {
      switch (action) {
        case "finish":
          if ((await stopRecording(admin, rec, rec.chunk_count, { endedBy: "sweep" })) === "transcribing") await submitRecording(admin, rec.id);
          break;
        case "discard":
          await stopRecording(admin, rec, 0, { endedBy: "sweep" });
          break;
        case "submit":
          await submitRecording(admin, rec.id);
          break;
        case "poll":
          await advanceRecording(admin, rec.id);
          break;
        case "retry-save":
          await claim(admin, rec.id, "saving", { status: "transcribing" });
          await advanceRecording(admin, rec.id);
          break;
        case "fail":
          await claim(admin, rec.id, "transcribing", {
            status: "failed",
            error: `Couldn't send the audio to AssemblyAI after ${MAX_SUBMIT_ATTEMPTS} tries.`,
          });
          break;
        case "delete-audio":
          await removeAudio(admin, rec);
          break;
      }
      moved += 1;
    } catch (err) {
      console.error(`[recordings] sweep ${action} failed for ${rec.id}:`, err);
    }
  }
  return { looked: rows.length, moved };
}

// ---- Telling the readers ----------------------------------------------------

// The notice for a recorded meeting that was cut short, or null: for
// the meeting's page and for the Run meeting bar once it is saved.
// Reads only the four facts the notice is made from.
export async function cutShortNoticeForMeeting(admin: SupabaseClient, meetingId: string): Promise<string | null> {
  const { data } = await admin
    .from("meeting_recordings")
    .select("ended_by, expected_ms, audio_ms, missing_chunks")
    .eq("meeting_id", meetingId)
    .maybeSingle<Pick<RecordingRow, "ended_by" | "expected_ms" | "audio_ms" | "missing_chunks">>();
  if (!data) return null;
  return cutShortNotice({
    endedBy: data.ended_by,
    expectedMs: data.expected_ms,
    audioMs: data.audio_ms,
    missingChunks: data.missing_chunks ?? 0,
  });
}
