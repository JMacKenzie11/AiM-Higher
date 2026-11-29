import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { vimeoEmbedUrl } from "@/lib/recap-video/vimeo";
import { resolveVideoThumbnail, shareUrlFor } from "@/lib/classroom/video-thumbnail";

export type ScoreVideo = { embedUrl: string; poster: string | null };

// The newest score video for a meeting (0331), with its cover image.
// Shared by the meeting page and the latest-meeting card on Meeting
// Summaries. An instance 0331 has not reached answers with an error:
// no video, nothing else.
export async function scoreVideoFor(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  meetingId: string
): Promise<ScoreVideo | null> {
  const { data, error } = await supabase
    .from("meeting_score_videos")
    .select("vimeo_id, vimeo_hash")
    .eq("meeting_id", meetingId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ vimeo_id: string; vimeo_hash: string | null }>();
  if (error || !data) return null;
  const share = shareUrlFor("vimeo", data.vimeo_id, data.vimeo_hash);
  return {
    embedUrl: vimeoEmbedUrl({ id: data.vimeo_id, hash: data.vimeo_hash }),
    poster: share ? await resolveVideoThumbnail(share) : null,
  };
}
