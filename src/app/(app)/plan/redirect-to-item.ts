import "server-only";

import { notFound, redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { meetingReturn } from "@/lib/meeting/return";
import { planItemHref, type PlanItemKind } from "@/lib/plan/item-href";

// The old detail pages, /plan/sfa/<id>, /plan/goal/<id> and
// /plan/priority/<id>. A focus area, goal or priority opens in the work
// drawer over the plan now (Jason, 2026-12-05), so each of these sends
// the reader there with that item open. Links in emails, Aimee's
// replies, bookmarks and older tabs keep working.
//
// Opened from the weekly meeting (?from=, lib/meeting/return), it goes
// back into the meeting with the item open on its Strategy step.
//
// The row is read under the reader's own session first, so an id they
// cannot see is a 404 here, as the page was.

const TABLES: Record<PlanItemKind, string> = {
  sfa: "strategic_focus_areas",
  goal: "annual_goals",
  priority: "priorities",
};

export async function redirectToPlanItem(
  kind: PlanItemKind,
  id: string,
  from: string | string[] | undefined
): Promise<never> {
  await requireProfile();
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await supabase.from(TABLES[kind]).select("id").eq("id", id).maybeSingle();
  if (!data) notFound();

  const meeting = meetingReturn(from);
  if (meeting) {
    const url = new URL(meeting, "http://x");
    url.searchParams.set("step", "strategy");
    url.searchParams.set("open", `${kind}:${id}`);
    redirect(url.pathname + url.search);
  }
  redirect(planItemHref(kind, id));
}
