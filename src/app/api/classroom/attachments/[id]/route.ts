import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth/current-user";
import { signAttachmentDownload } from "@/lib/classroom/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/classroom/attachments/<id>
//
// Downloads one file from a Classroom section: checks the caller can
// read it, then redirects to a link signed for this click.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  await requireProfile();
  const { id } = await params;
  const url = await signAttachmentDownload(id);
  if (!url) {
    return new Response("That file isn't available.", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return NextResponse.redirect(url, {
    status: 302,
    headers: { "Cache-Control": "no-store" },
  });
}
