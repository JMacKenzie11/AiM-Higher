import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { parseVimeoUrl, vimeoEmbedUrl } from "@/lib/recap-video/vimeo";
import { AddRefused } from "./adds";
import { ReadFailed } from "./reads";

// HOW-TO VIDEOS FOR A GROK BOT (0343). Jason, 2026-12-07: Claude
// records a task in AiMS HQ, silent, with a narration script and cues
// (scripts/how-to/); a Grok Bot fetches it here, voices it in Aimee's
// voice, posts it to Vimeo and hands the link back with
// saveHowToVideo. Aimee then opens her answer to "how do I…" with it.
//
// Both go through a function on the assistant's token, as the person,
// which allows a system admin only (the videos are one library for
// every company, like the Classroom).
//
// THE ONE USE OF THE SERVICE ROLE HERE: signing the download link.
// Storage refuses an AI app's token outright (0270 puts
// assistant_refused on storage.objects), so the recording cannot be
// signed as the person. assistant_how_to_recordings() has already
// decided they may have it and returned its path; this signs that path
// and nothing else, for an hour.

const RECORDINGS_BUCKET = "how-to-recordings";
const LINK_SECONDS = 60 * 60;

type Recording = {
  recording_id: string;
  task_key: string;
  title: string;
  route: string;
  roles: string[];
  narration: string;
  cues: Array<{ at: number; text: string }>;
  duration_seconds: number;
  storage_path: string;
  recorded_at: string;
  video_url: string | null;
  needs_voicing: boolean;
};

function refusedFor(error: { code?: string; message?: string }): never {
  if (error.code === "42501") {
    throw new AddRefused("Only a system admin can work on how-to videos.", "not_admin");
  }
  throw new ReadFailed(error.code ?? "unknown");
}

export async function getHowToRecording(
  db: SupabaseClient,
  args: { task_key?: string }
): Promise<Record<string, unknown>> {
  const { data, error } = await db.rpc("assistant_how_to_recordings", { p_task_key: args.task_key ?? null });
  if (error) refusedFor(error);
  const recordings = (data ?? []) as Recording[];
  if (args.task_key && recordings.length === 0) {
    throw new AddRefused(`There is no recording for ${args.task_key}. Call this without task_key to list the ones waiting.`, "no_recording");
  }
  if (recordings.length === 0) return { status: "nothing_waiting", recordings: [] };

  const storage = (await createSupabaseAdminClient(getCurrentInstanceConfig())).storage.from(RECORDINGS_BUCKET);
  const out = await Promise.all(
    recordings.map(async (r) => {
      const { data: signed } = await storage.createSignedUrl(r.storage_path, LINK_SECONDS, {
        download: `${r.task_key}.webm`,
      });
      return {
        task_key: r.task_key,
        title: r.title,
        page: r.route,
        duration_seconds: Number(r.duration_seconds),
        narration: r.narration,
        cues: r.cues,
        recording_url: signed?.signedUrl ?? null,
        recording_format: "WebM (VP8), 1280x720, no sound",
        recorded_at: r.recorded_at,
        // A video already saved for this task: replace it on Vimeo
        // (Replace video) so its link stays the same.
        current_video_url: r.video_url,
        needs_voicing: r.needs_voicing,
      };
    })
  );
  return {
    status: "found",
    link_valid_for_minutes: LINK_SECONDS / 60,
    recordings: out,
  };
}

export async function saveHowToVideo(
  db: SupabaseClient,
  args: { task_key: string; video_url: string }
): Promise<Record<string, unknown>> {
  if (!parseVimeoUrl(args.video_url)) {
    throw new AddRefused(
      "That isn't a Vimeo video link. Use the video's Vimeo link, such as https://vimeo.com/123456789.",
      "bad_url"
    );
  }
  const { data, error } = await db.rpc("assistant_save_how_to_video", {
    p_task_key: args.task_key,
    p_video_url: args.video_url.trim(),
  });
  if (error) {
    if (error.code === "22023") {
      throw new AddRefused(
        (error.message ?? "").includes("no recording")
          ? `There is no recording for ${args.task_key}. get_how_to_recording lists the tasks.`
          : "That isn't a Vimeo video link. Use the video's Vimeo link, such as https://vimeo.com/123456789.",
        "bad_input"
      );
    }
    refusedFor(error);
  }
  const row = data as { task_key: string; title: string; route: string; vimeo_id: string; vimeo_hash: string | null; updated_at: string };
  return {
    saved: true,
    task_key: row.task_key,
    title: row.title,
    page: row.route,
    saved_at: row.updated_at,
    embed_url: vimeoEmbedUrl({ id: row.vimeo_id, hash: row.vimeo_hash }),
    shows_in: "Aimee's answers about this task, for the roles it is for",
  };
}
