"use server";

import { after } from "next/server";
import { headers } from "next/headers";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { hostnameFromHeaders } from "@/lib/instances/request";
import { canManageCompanyMeetings } from "@/lib/transcripts/retry";
import { assemblyAiConfigured } from "./assemblyai";
import { chunkPath } from "./format";
import {
  BUCKET,
  advanceRecording,
  cutShortNoticeForMeeting,
  loadRecording,
  removeAudio,
  stopRecording,
  submitRecording,
  type RecordingRow,
} from "./pipeline";

// RECORDING THE WEEKLY MEETING from Run meeting (Jason, 2026-12-21;
// migration 0353). The browser records the room and calls these as it
// goes: start, a signed upload URL for each minute of audio, then stop
// (or discard), then how it is getting on.
//
// Allowed roles: system_admin, the company's own company_admin and an
// assigned aims_guide (canManageCompanyMeetings): the people who may
// upload a transcript, which includes a portfolio admin a system admin
// switched on as the company's admin (0245). The company is always the caller's scoped company, and a
// recording is only ever touched through it, so nobody reaches another
// company's recording by its id.
//
// meeting_recordings has no rule for anyone signed in; these checks are
// the boundary, and every write is with the service role.

type Fail = { ok: false; message: string };

const MAX_CHUNKS = 600; // ten hours of one-minute pieces

async function caller(): Promise<{ companyId: string } | Fail> {
  if (!assemblyAiConfigured()) return { ok: false, message: "Recording isn't set up on this site." };
  const session = await requireProfile();
  const companyId = await getEffectiveCompanyId(session);
  if (!companyId) return { ok: false, message: "Choose a company first." };
  if (!canManageCompanyMeetings(session.profile, companyId)) {
    return { ok: false, message: "Only an admin or coach can record a meeting." };
  }
  return { companyId };
}

async function ownRecording(id: string): Promise<{ rec: RecordingRow; admin: Awaited<ReturnType<typeof createSupabaseAdminClient>> } | Fail> {
  const who = await caller();
  if ("ok" in who) return who;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, message: "That recording wasn't found." };
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const rec = await loadRecording(admin, id);
  if (!rec || rec.company_id !== who.companyId) return { ok: false, message: "That recording wasn't found." };
  return { rec, admin };
}

// Where AssemblyAI can call back to: this instance's own address. None
// for a laptop, which it cannot reach; the page asks instead.
async function webhookBase(): Promise<string | null> {
  const host = hostnameFromHeaders(await headers(), "");
  if (!host || /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(host)) return null;
  return `https://${host}`;
}

export async function startRecording(mimeType: string): Promise<{ ok: true; id: string } | Fail> {
  const who = await caller();
  if ("ok" in who) return who;
  const mime = mimeType.split(";")[0].trim().toLowerCase();
  if (!/^audio\/(webm|mp4|ogg)$/.test(mime)) return { ok: false, message: "This browser can't record audio AiMS HQ can use." };

  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());

  // One at a time per company. One left running by a closed tab (no
  // audio for three minutes) is stopped and transcribed with what it
  // has; a live one blocks.
  const { data: live } = await admin
    .from("meeting_recordings")
    .select("id, updated_at")
    .eq("company_id", who.companyId)
    .eq("status", "recording")
    .maybeSingle<{ id: string; updated_at: string }>();
  if (live) {
    if (Date.now() - Date.parse(live.updated_at) < 3 * 60_000) {
      return { ok: false, message: "This company's meeting is already being recorded on another screen." };
    }
    const old = await loadRecording(admin, live.id);
    if (old && (await stopRecording(admin, old, old.chunk_count, { endedBy: "replaced" })) === "transcribing") {
      after(() => submitRecording(admin, old.id));
    }
  }

  const session = await requireProfile();
  const { data, error } = await admin
    .from("meeting_recordings")
    .insert({
      company_id: who.companyId,
      started_by: session.profile.id,
      mime_type: mime,
      webhook_base: await webhookBase(),
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) {
    if (error?.code === "23505") {
      return { ok: false, message: "This company's meeting is already being recorded on another screen." };
    }
    console.error("[recordings] start failed:", error?.message);
    return { ok: false, message: "Couldn't start recording. Try again." };
  }
  return { ok: true, id: data.id };
}

// Somewhere to put minute `seq` of the audio: a signed upload URL, good
// for that one file. Asking for it also says the recording is alive.
export async function recordingChunkUrl(id: string, seq: number): Promise<{ ok: true; url: string } | Fail> {
  const got = await ownRecording(id);
  if ("ok" in got) return got;
  const { rec, admin } = got;
  if (rec.status !== "recording") return { ok: false, message: "This recording has stopped." };
  if (!Number.isInteger(seq) || seq < 0 || seq >= MAX_CHUNKS) return { ok: false, message: "This recording is too long." };

  const { data, error } = await admin.storage
    .from(BUCKET)
    .createSignedUploadUrl(chunkPath(rec.company_id, rec.id, seq), { upsert: true });
  if (error || !data) {
    console.error("[recordings] upload url failed:", error?.message);
    return { ok: false, message: "Couldn't save this minute of audio." };
  }
  await admin
    .from("meeting_recordings")
    .update({ chunk_count: Math.max(rec.chunk_count, seq + 1), updated_at: new Date().toISOString() })
    .eq("id", rec.id)
    .eq("status", "recording");
  return { ok: true, url: data.signedUrl };
}

// Still here, while paused: no minute of audio arrives during a pause,
// so this keeps the sweep and another screen from taking it for a
// recording whose page went away.
export async function recordingHeartbeat(id: string): Promise<{ ok: true; status: string } | Fail> {
  const got = await ownRecording(id);
  if ("ok" in got) return got;
  const { rec, admin } = got;
  if (rec.status === "recording") {
    await admin
      .from("meeting_recordings")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", rec.id)
      .eq("status", "recording");
  }
  return { ok: true, status: rec.status };
}

// Stopped: transcribe it. `chunks` is how many minutes the browser
// made, in case the last one's URL was never asked for. `elapsedMs` is
// the page's clock: how long the meeting was meant to be, to hold the
// audio against.
export async function finishRecording(id: string, chunks: number, elapsedMs?: number): Promise<{ ok: true; status: string } | Fail> {
  const got = await ownRecording(id);
  if ("ok" in got) return got;
  const { rec, admin } = got;
  if (rec.status !== "recording") return { ok: true, status: rec.status };
  const n = Number.isInteger(chunks) ? Math.min(Math.max(chunks, 0), MAX_CHUNKS) : 0;
  const expectedMs = Number.isFinite(elapsedMs) && elapsedMs! >= 0 && elapsedMs! <= MAX_CHUNKS * 60_000 ? elapsedMs! : null;
  const status = await stopRecording(admin, rec, n, { endedBy: "stop", expectedMs });
  if (status === "transcribing") after(() => submitRecording(admin, rec.id));
  return { ok: true, status: status ?? (await loadRecording(admin, id))?.status ?? "missing" };
}

// Stopped, and not wanted: the audio is deleted, nothing is transcribed.
export async function discardRecording(id: string): Promise<{ ok: true } | Fail> {
  const got = await ownRecording(id);
  if ("ok" in got) return got;
  const { rec, admin } = got;
  if (rec.status !== "recording") return { ok: false, message: "This recording has already been sent to be transcribed." };
  const { data } = await admin
    .from("meeting_recordings")
    .update({ status: "discarded", finished_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", rec.id)
    .eq("status", "recording")
    .select("chunk_count")
    .maybeSingle<{ chunk_count: number }>();
  if (!data) return { ok: false, message: "This recording has already been sent to be transcribed." };
  after(() => removeAudio(admin, { ...rec, status: "discarded", chunk_count: data.chunk_count }));
  return { ok: true };
}

// How it is getting on, for the page while it shows "Transcribing".
// Asking moves it on when AssemblyAI is done, so it finishes on a
// laptop, which AssemblyAI cannot call back to.
export async function recordingStatus(
  id: string
): Promise<{ ok: true; status: string; meetingId: string | null; notice: string | null } | Fail> {
  const got = await ownRecording(id);
  if ("ok" in got) return got;
  const { rec, admin } = got;
  let status = rec.status;
  if (status === "transcribing" && rec.provider_id) {
    try {
      status = await advanceRecording(admin, rec.id);
    } catch (err) {
      console.error(`[recordings] status check failed for ${rec.id}:`, err);
    }
  }
  const fresh = status === rec.status ? rec : await loadRecording(admin, rec.id);
  // Once it is a meeting: was the recording cut short?
  const notice = status === "done" && fresh?.meeting_id ? await cutShortNoticeForMeeting(admin, fresh.meeting_id).catch(() => null) : null;
  return { ok: true, status, meetingId: fresh?.meeting_id ?? null, notice };
}
