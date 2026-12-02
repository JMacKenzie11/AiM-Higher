import "server-only";

import { cookies, headers } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { currentRequestOrigin } from "@/lib/instances/origin";
import { hashIp, leadKey, signLead, verifyLead } from "./token";
import { normaliseAnswers, totals, type Answers } from "./scorecard";

// The public scorecard's only door to the database. It runs with the
// service role because the visitor is not signed in; so every read and
// write here is narrowed by hand to the one lead whose signed cookie the
// visitor holds, and only on the primary instance (0337, as 0295).

export const LEAD_COOKIE = "hb_lead";
const COOKIE_DAYS = 120;

export type LeadRow = {
  id: string;
  first_name: string;
  email: string;
  arrived_via: "link" | "kit";
  answers: unknown;
  hours_a_week: number;
  hourly_value: number | null;
  top_tasks: string[];
  plan_seen_at: string | null;
  booking_clicked_at: string | null;
  kit_subscriber_id: string | null;
  kit_synced_at: string | null;
  created_at: string;
};

export type Ctx = { db: SupabaseClient; key: Buffer };

// Null off the primary instance, so the caller can answer "not found".
export async function publicContext(): Promise<Ctx | null> {
  const instance = await getCurrentInstanceConfig();
  const db = await createSupabaseAdminClient(instance);
  const { data, error } = await db.from("instance_settings").select("is_primary").maybeSingle<{ is_primary: boolean }>();
  if (error || data?.is_primary !== true) return null;
  return { db, key: leadKey(instance.supabaseServiceKey) };
}

export async function clientIpHash(key: Buffer): Promise<string | null> {
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || h.get("x-real-ip") || "";
  return ip ? hashIp(ip, key) : null;
}

export async function leadFromCookie(ctx: Ctx): Promise<LeadRow | null> {
  const id = verifyLead((await cookies()).get(LEAD_COOKIE)?.value, ctx.key);
  if (!id) return null;
  const { data } = await ctx.db.from("hours_back_leads").select("*").eq("id", id).maybeSingle<LeadRow>();
  return data ?? null;
}

export async function setLeadCookie(id: string, key: Buffer): Promise<void> {
  (await cookies()).set(LEAD_COOKIE, signLead(id, key), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COOKIE_DAYS * 24 * 3600,
  });
}

export async function resultsLink(id: string, key: Buffer): Promise<string> {
  return `${await currentRequestOrigin()}/hours/r/${signLead(id, key)}`;
}

// The stored columns that follow from the answers, worked out here and
// never taken from the page.
export function derived(a: Answers) {
  const t = totals(a);
  return {
    answers: a,
    hours_a_week: Math.round(t.hours * 10) / 10,
    hourly_value: a.rate,
    top_tasks: t.top.map((x) => x.name),
  };
}

export function answersOf(row: LeadRow): Answers {
  return normaliseAnswers(row.answers);
}

// For the page: the lead in this browser, if any.
export async function currentLead(ctx: Ctx): Promise<{ firstName: string; answers: Answers; planSeen: boolean } | null> {
  const lead = await leadFromCookie(ctx);
  return lead ? { firstName: lead.first_name, answers: answersOf(lead), planSeen: lead.plan_seen_at !== null } : null;
}
