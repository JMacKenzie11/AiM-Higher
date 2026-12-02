import { NextResponse, type NextRequest } from "next/server";
import { publicContext, setLeadCookie } from "@/lib/hours-back/store";
import { verifyLead } from "@/lib/hours-back/token";

// A lead's own link, from their results email: /hours/r/<signed id>.
// Puts the lead back in this browser and opens their scorecard. A bad
// or old link opens the start screen instead, with nothing loaded.
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ctx = await publicContext();
  if (!ctx) return new NextResponse("Not found", { status: 404 });
  const id = verifyLead(token, ctx.key);
  if (id) {
    const { data } = await ctx.db.from("hours_back_leads").select("id").eq("id", id).maybeSingle<{ id: string }>();
    if (data) await setLeadCookie(data.id, ctx.key);
  }
  return NextResponse.redirect(new URL("/hours", request.url), { headers: { "Cache-Control": "no-store" } });
}
