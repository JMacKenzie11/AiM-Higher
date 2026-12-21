import "server-only";

import { after, type NextRequest } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { WEBHOOK_HEADER, advanceRecording, loadRecording, tokenMatches } from "@/lib/recordings/pipeline";

// ASSEMBLYAI CALLS BACK here when a recorded meeting's transcript is
// done (or has failed): ?r=<recording id>, with the one-off value it
// was given in the X-AiMS-Recording-Token header (migration 0353).
// The instance is the one this address belongs to, as for every
// request.
//
// The body ({ transcript_id, status }) is not trusted: the recording's
// own AssemblyAI id is read back from AssemblyAI. A wrong or missing
// value is a 401 and nothing happens. AssemblyAI wants an answer within
// 10 seconds, so the saving runs after the response; if it fails, the
// transcripts cron's sweep tries again.

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest): Promise<Response> {
  const id = req.nextUrl.searchParams.get("r") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const token = req.headers.get(WEBHOOK_HEADER) ?? "";

  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const rec = await loadRecording(admin, id);
  if (!rec || !tokenMatches(token, rec.webhook_token_hash)) {
    return new Response("Unauthorized", { status: 401 });
  }

  after(async () => {
    try {
      await advanceRecording(admin, id);
    } catch (err) {
      console.error(`[recordings] webhook for ${id} failed:`, err);
    }
  });
  return new Response("ok", { status: 200 });
}
