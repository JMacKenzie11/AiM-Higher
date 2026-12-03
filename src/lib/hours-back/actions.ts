"use server";

import { after } from "next/server";
import { canFinish, defaultAnswers, dollars, normaliseAnswers, oneDecimal, totals, type Answers } from "./scorecard";
import { findSubscriber, kitEnabled, tagSubscriber, upsertSubscriber, type KitFields } from "./kit";
import { clientIpHash, derived, leadFromCookie, publicContext, resultsLink, setLeadCookie, type Ctx, type LeadRow } from "./store";

// The public scorecard's actions (/hours). Nobody is signed in. Writes
// go through the service role (store.ts) and touch only the lead whose
// signed cookie the visitor holds. Kit calls run after the response, so
// a slow or failing Kit never holds up the page.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Sign-ups from one address in an hour before we stop accepting more.
const STARTS_PER_HOUR = 8;
const BOOKING_FALLBACK = "https://aims-institute.com/ai-consulting/#deposit-checkout";

export type StartResult = { ok: true; firstName: string; answers: Answers } | { ok: false; error: string };

export async function startScorecard(input: { firstName: string; email: string; website?: string; fromKit?: boolean }): Promise<StartResult> {
  const ctx = await publicContext();
  if (!ctx) return { ok: false, error: "This page is not available here." };
  const firstName = (input.firstName ?? "").trim().slice(0, 100);
  const email = (input.email ?? "").trim().toLowerCase().slice(0, 320);
  if (!firstName) return { ok: false, error: "Add your first name." };
  if (!EMAIL.test(email)) return { ok: false, error: "Check your email address. It needs an @ and a domain." };

  // A filled hidden field is a bot. Answer as if it worked; save nothing.
  if (input.website) return { ok: true, firstName, answers: defaultAnswers() };

  const ipHash = await clientIpHash(ctx.key);
  if (ipHash) {
    const { count } = await ctx.db
      .from("hours_back_leads")
      .select("id", { count: "exact", head: true })
      .eq("ip_hash", ipHash)
      .gte("created_at", new Date(Date.now() - 3600_000).toISOString());
    if ((count ?? 0) >= STARTS_PER_HOUR) return { ok: false, error: "Too many scorecards from here in the last hour. Try again later." };
  }

  // Someone who arrived from a Kit email and is on the list.
  const viaKit = input.fromKit === true && (await findSubscriber(email)) !== null;
  const answers = defaultAnswers();
  const { data, error } = await ctx.db
    .from("hours_back_leads")
    .insert({ first_name: firstName, email, arrived_via: viaKit ? "kit" : "link", ip_hash: ipHash, ...derived(answers) })
    .select("*")
    .single<LeadRow>();
  if (error || !data) {
    console.error("hours-back: could not save a lead", { code: error?.code });
    return { ok: false, error: "We couldn't start your scorecard. Try again in a moment." };
  }
  await setLeadCookie(data.id, ctx.key);
  const link = await resultsLink(data.id, ctx.key);
  after(() => syncKit(ctx, data, { hours_back_results_link: link }, process.env.KIT_HOURS_BACK_STARTED_TAG_ID));
  return { ok: true, firstName, answers };
}

export async function saveAnswers(raw: unknown): Promise<{ ok: boolean }> {
  const ctx = await publicContext();
  const lead = ctx && (await leadFromCookie(ctx));
  if (!ctx || !lead) return { ok: false };
  const answers = normaliseAnswers(raw);
  const { error } = await ctx.db
    .from("hours_back_leads")
    .update({ ...derived(answers), updated_at: new Date().toISOString() })
    .eq("id", lead.id);
  return { ok: !error };
}

// They reached their plan: save, and tell Kit, which sends the results.
export async function finishScorecard(raw: unknown): Promise<{ ok: boolean }> {
  const ctx = await publicContext();
  const lead = ctx && (await leadFromCookie(ctx));
  if (!ctx || !lead) return { ok: false };
  const answers = normaliseAnswers(raw);
  if (!canFinish(answers)) return { ok: false };
  const now = new Date().toISOString();
  const { data, error } = await ctx.db
    .from("hours_back_leads")
    .update({ ...derived(answers), updated_at: now, plan_seen_at: lead.plan_seen_at ?? now })
    .eq("id", lead.id)
    .select("*")
    .single<LeadRow>();
  if (error || !data) return { ok: false };
  const t = totals(answers);
  const fields: KitFields = {
    hours_back_hours: oneDecimal(t.hours),
    hours_back_yearly_cost: dollars(t.yearlyCost),
    hours_back_top_tasks: t.top.map((x) => x.name).join("; "),
    hours_back_results_link: await resultsLink(data.id, ctx.key),
  };
  after(() => syncKit(ctx, data, fields, process.env.KIT_HOURS_BACK_FINISHED_TAG_ID));
  return { ok: true };
}

export async function bookCall(): Promise<{ url: string }> {
  const base = process.env.HOURS_BACK_BOOKING_URL?.trim() || BOOKING_FALLBACK;
  const ctx = await publicContext();
  const lead = ctx && (await leadFromCookie(ctx));
  if (ctx && lead) {
    await ctx.db
      .from("hours_back_leads")
      .update({ booking_clicked_at: lead.booking_clicked_at ?? new Date().toISOString() })
      .eq("id", lead.id);
  }
  return { url: base };
}

async function syncKit(ctx: Ctx, lead: LeadRow, fields: KitFields, tagId: string | undefined): Promise<void> {
  if (!kitEnabled()) return;
  try {
    const id = await upsertSubscriber({ email: lead.email, firstName: lead.first_name, fields });
    await tagSubscriber(tagId, lead.email);
    await ctx.db
      .from("hours_back_leads")
      .update({ kit_subscriber_id: id ?? lead.kit_subscriber_id, kit_synced_at: new Date().toISOString() })
      .eq("id", lead.id);
  } catch (e) {
    console.error("hours-back: Kit sync failed", { lead: lead.id, message: e instanceof Error ? e.message : "unknown" });
  }
}

