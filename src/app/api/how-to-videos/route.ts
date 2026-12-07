import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { isHowToTaskKey } from "@/lib/how-to/videos";
import { parseVimeoUrl, vimeoEmbedUrl } from "@/lib/recap-video/vimeo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/how-to-videos?task=<task_key>
//
// What Aimee's video card needs (HowToVideoCard): the title, the length
// and the player link. Read as the caller (how_to_videos is read by
// everyone signed in, 0343), and only a video for the caller's role, so
// a card can show nothing the catalog would not. Nothing is written.
export async function GET(request: Request) {
  const session = await requireProfile();
  const task = new URL(request.url).searchParams.get("task") ?? "";
  if (!isHowToTaskKey(task)) return NextResponse.json({ video: null }, { status: 404 });

  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await supabase
    .from("how_to_videos")
    .select("task_key, title, duration_seconds, video_url, roles")
    .eq("task_key", task)
    .eq("archived", false)
    .maybeSingle<{ task_key: string; title: string; duration_seconds: number; video_url: string; roles: string[] }>();
  const vimeo = data ? parseVimeoUrl(data.video_url) : null;
  if (!data || !vimeo || (data.roles.length > 0 && !data.roles.includes(session.profile.role))) {
    return NextResponse.json({ video: null }, { status: 404 });
  }
  return NextResponse.json(
    {
      video: {
        task_key: data.task_key,
        title: data.title,
        duration_seconds: Number(data.duration_seconds),
        // Vimeo's own title, byline and portrait hidden, as for the
        // meeting videos; it starts when the modal opens.
        embed_url: `${vimeoEmbedUrl(vimeo)}&autoplay=1`,
      },
    },
    { headers: { "Cache-Control": "private, max-age=300" } }
  );
}
