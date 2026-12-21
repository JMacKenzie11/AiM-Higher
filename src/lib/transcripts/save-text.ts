import "server-only";

import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { contentHash } from "./route";
import { processPendingMeetings } from "./ingest";

// A TRANSCRIPT'S TEXT BECOMES A MEETING of one company, waiting to be
// analysed, then the analysis starts after the response. Shared by the
// upload card (upload-action.ts) and meeting recording
// (lib/recordings/pipeline.ts), so a recorded meeting is analysed
// exactly as an uploaded one.
//
// Callers have already decided the caller may. The row is written with
// the service-role client, as ingest writes it.

export type SaveTextResult = { ok: true; id: string } | { ok: false; reason: "duplicate" | "error"; message?: string };

export async function saveTranscriptText(
  admin: SupabaseClient,
  input: {
    companyId: string;
    kind: "team" | "coaching";
    text: string;
    title: string;
    fileName: string;
    // provider_file_id is NOT NULL; with no provider it says where the
    // text came from: upload:<hash>, recording:<id>.
    providerFileId: (hash: string) => string;
    heldAt: string;
  }
): Promise<SaveTextResult> {
  const hash = contentHash(input.text);
  // meetings-kind: the duplicate guard spans both kinds, as the unique
  // index (company_id, content_hash) does. Only the id is read.
  const { data: existing } = await admin
    .from("meetings")
    .select("id")
    .eq("company_id", input.companyId)
    .eq("content_hash", hash)
    .maybeSingle();
  if (existing) return { ok: false, reason: "duplicate" };

  // meetings-kind: a write, of the kind the caller asked for.
  const { data: row, error } = await admin
    .from("meetings")
    .insert({
      company_id: input.companyId,
      source_id: null,
      provider_file_id: input.providerFileId(hash),
      file_name: input.fileName,
      content_hash: hash,
      routed_by_alias: null,
      transcript_text: input.text,
      meeting_title: input.title,
      status: "pending",
      created_at: input.heldAt,
      kind: input.kind,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !row) {
    if (error?.code === "23505") return { ok: false, reason: "duplicate" };
    return { ok: false, reason: "error", message: error?.message };
  }

  // After the response, as Try again does. If after() is unavailable
  // the transcripts cron picks the pending meeting up within 15 minutes.
  const run = async () => {
    try {
      await processPendingMeetings({ meetingId: row.id });
    } catch (err) {
      console.error(`[save-transcript] analysis failed for ${row.id}:`, err);
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
  return { ok: true, id: row.id };
}
