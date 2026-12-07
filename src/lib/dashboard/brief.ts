import "server-only";
import { loadFollowThroughRows } from "@/lib/commitments/follow-through-rows";
import type { FollowThroughRow } from "@/lib/commitments/follow-through";

import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { summarizeFollowThrough } from "@/lib/commitments/follow-through";
import { getCurrentQuarter } from "@/lib/quarters/service";
import { todayInTimezone } from "@/lib/dates";
import { logCoachTokenUsage } from "@/lib/coach/usage";
import type { Commitment, Priority } from "@/lib/types";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { callSettings } from "@/lib/transcripts/model";

// Once-a-day AI "Week in review" for the dashboard.
//
// Caching model: one row per (company_id, brief_date). First admin
// through the door on a given day writes the row; the rest read it.
// A day rolls over in the COMPANY's timezone so the brief doesn't
// spuriously invalidate at UTC midnight.
//
// Model: reuses ANTHROPIC_COACH_MODEL so ops can pin one model
// across coaching + brief. Falls back to claude-sonnet-5 if unset.

export type DashboardBrief = {
  content: string;
  generatedAt: string; // ISO
  brief_date: string; // YYYY-MM-DD (company tz)
};

const SUMMARY_SYSTEM = `You are writing a short, positive read on how the last week of execution went, in the voice of a thoughtful leader briefing their team. The AiMS methodology treats follow-through as something to recognize publicly, so lead with what worked and where momentum is building.

Voice
- Written prose, not chat. Complete sentences. Occasional contractions are fine. No slang or casual filler — avoid phrases like "zoom out," "sitting on," "the real story," "you've got," "nothing hanging," "once X shows up."
- No corporate jargon either — avoid "leverage," "demonstrates," "highlights," "notably," "furthermore," "moving forward," "actionable insights," "kudos," "shoutout."

Framing (this is the important part)
- Do NOT name any individual — positive or negative. Recognition and reflection both live at the team or company level. Never single anyone out.
- Lead with what worked: which priorities moved forward, what got closed out on time, where momentum is building.
- Anything that slipped is reframed as an OPPORTUNITY — a place where reflection or a small adjustment could compound. Use words like "opportunity," "a chance to," "worth revisiting," "room to sharpen." Do NOT use words like "behind," "slipping," "falling short," "missed," "the real story," "the whole story," "issue," "concern."
- If a pattern is worth surfacing, offer it as an invitation to the team ("worth a conversation together") rather than a diagnosis.
- Close on where things are pointed, not on a summary.

Structure
- Exactly one paragraph, 3–5 sentences. Nothing else. No preamble, no headings, no bullet lists, no closing wrap-up.
- Real numbers are welcome when they add weight; skip decimals.
- Do not repeat "the team" three times — vary the subject.`;

// SHA-256 of the current prompt text, stored on each cached row.
// Changes to SUMMARY_SYSTEM automatically invalidate old rows the
// next time the dashboard loads — no timestamp bookkeeping required.
const PROMPT_HASH = crypto
  .createHash("sha256")
  .update(SUMMARY_SYSTEM)
  .digest("hex")
  .slice(0, 16);

const DEFAULT_MODEL = "claude-sonnet-5";
const MAX_TOKENS = 400;

// The most recent brief already written for the company, for someone
// who reads it and does not generate it. Everyone in a company reads
// the brief (0253, phase D of docs/investigations/open-data.md);
// generating and storing it stays with the admins, so a team member's
// visit never makes a model call or a write.
export async function getLatestDashboardBrief(companyId: string): Promise<DashboardBrief | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await supabase
    .from("dashboard_ai_briefs")
    .select("content, generated_at, brief_date")
    .eq("company_id", companyId)
    .order("brief_date", { ascending: false })
    .limit(1)
    .maybeSingle<{ content: string; generated_at: string; brief_date: string }>();
  return data ? { content: data.content, generatedAt: data.generated_at, brief_date: data.brief_date } : null;
}

export async function getOrGenerateDashboardBrief(
  companyId: string,
  currentAdminId: string
): Promise<DashboardBrief | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const { data: company } = await supabase
    .from("companies")
    .select("id, name, timezone")
    .eq("id", companyId)
    .maybeSingle<{ id: string; name: string; timezone: string }>();
  if (!company) return null;

  const tz = company.timezone ?? "America/Anchorage";
  const { iso: today } = todayInTimezone(tz);

  const { data: cached } = await supabase
    .from("dashboard_ai_briefs")
    .select("id, content, generated_at, brief_date, prompt_hash")
    .eq("company_id", companyId)
    .eq("brief_date", today)
    .maybeSingle<{
      id: string;
      content: string;
      generated_at: string;
      brief_date: string;
      prompt_hash: string | null;
    }>();
  if (cached) {
    if (cached.prompt_hash === PROMPT_HASH) {
      return {
        content: cached.content,
        generatedAt: cached.generated_at,
        brief_date: cached.brief_date,
      };
    }
    // Prompt has changed since this row was written; drop it and
    // regenerate so the new tone shows up on this same page load.
    await supabase.from("dashboard_ai_briefs").delete().eq("id", cached.id);
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;

  const snapshot = await buildWeeklySnapshot(companyId, company.name, today);
  const model = process.env.ANTHROPIC_COACH_MODEL || DEFAULT_MODEL;
  const client = new Anthropic({ apiKey });

  let content: string;
  try {
    const response = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      ...callSettings(model, "off"),
      system: [
        {
          type: "text",
          text: SUMMARY_SYSTEM,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [{ role: "user", content: snapshot }],
    });
    if (response.usage) {
      void logCoachTokenUsage({
        conversationId: null,
        companyId,
        purpose: "brief",
        model,
        usage: response.usage,
      });
    }
    content = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (!content) return null;
  } catch {
    return null;
  }

  const insert = await supabase
    .from("dashboard_ai_briefs")
    .insert({
      company_id: companyId,
      brief_date: today,
      content,
      generated_by: currentAdminId,
      prompt_hash: PROMPT_HASH,
    })
    .select("content, generated_at, brief_date")
    .maybeSingle<{
      content: string;
      generated_at: string;
      brief_date: string;
    }>();

  // Race with another admin's insert on the same day: our unique index
  // rejects one of the two. Re-read the winning row so both viewers
  // see the same brief.
  if (!insert.data) {
    const { data: winner } = await supabase
      .from("dashboard_ai_briefs")
      .select("content, generated_at, brief_date")
      .eq("company_id", companyId)
      .eq("brief_date", today)
      .maybeSingle<{
        content: string;
        generated_at: string;
        brief_date: string;
      }>();
    if (!winner) return null;
    return {
      content: winner.content,
      generatedAt: winner.generated_at,
      brief_date: winner.brief_date,
    };
  }

  return {
    content: insert.data.content,
    generatedAt: insert.data.generated_at,
    brief_date: insert.data.brief_date,
  };
}

// ---- Snapshot ----------------------------------------------------

async function buildWeeklySnapshot(
  companyId: string,
  companyName: string,
  today: string
): Promise<string> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const openQuarter = await getCurrentQuarter(companyId);

  const weekStart = addDays(today, -6);

  const [recentRes, priorityRes, quarterRes] = await Promise.all([
    supabase
      .from("commitments")
      .select("owner_id, status, description, missed_reason, week_ending, due_date, priority_id")
      .eq("company_id", companyId)
      .gte("week_ending", weekStart)
      .lte("week_ending", today)
      .is("deleted_at", null)
      .is("parked_at", null),
    supabase
      .from("priorities")
      .select("title, status, owner_id, archived")
      .eq("company_id", companyId)
      .eq("archived", false),
    // Commitments AND the weeks of any recurring ones, through the
    // shared loader so this cannot count a different population from
    // the companies list. See follow-through-rows.ts.
    openQuarter
      ? loadFollowThroughRows(supabase, companyId, {
          from: openQuarter.start_date,
          to: openQuarter.end_date,
        })
      : Promise.resolve([] as FollowThroughRow[]),
  ]);
  const recentCommitments = recentRes.data;
  const priorities = priorityRes.data;
  const quarterKeep = quarterRes;

  const rows = (recentCommitments ?? []) as Array<
    Pick<
      Commitment,
      "owner_id" | "status" | "description" | "missed_reason" | "week_ending" | "due_date" | "priority_id"
    >
  >;

  const ownerIds = Array.from(new Set(rows.map((r) => r.owner_id)));
  const priorityIds = Array.from(
    new Set(
      rows
        .map((r) => r.priority_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  const [{ data: profiles }, { data: priorityRows }] = await Promise.all([
    ownerIds.length > 0
      ? supabase.from("profiles").select("id, full_name").in("id", ownerIds)
      : Promise.resolve({ data: [] }),
    priorityIds.length > 0
      ? supabase.from("priorities").select("id, title").in("id", priorityIds)
      : Promise.resolve({ data: [] }),
  ]);
  const nameById = new Map(
    ((profiles ?? []) as Array<{ id: string; full_name: string }>).map((p) => [
      p.id,
      p.full_name,
    ])
  );
  const priorityTitleById = new Map(
    ((priorityRows ?? []) as Array<{ id: string; title: string }>).map((p) => [
      p.id,
      p.title,
    ])
  );

  const keptOnTime = rows.filter((r) => r.status === "kept_on_time").length;
  const keptLate = rows.filter((r) => r.status === "kept_late").length;
  // Missed, not "closed late": this line called missed commitments
  // "closed late", so the model writing the brief read misses as late
  // keeps.
  const missed = rows.filter((r) => r.status === "missed").length;
  const stillOpen = rows.filter((r) => r.status === "open").length;

  const missedThisWeek = rows.filter((r) => r.status === "missed");

  const priorityBucket = new Map<string, number>();
  for (const p of (priorities ?? []) as Array<Pick<Priority, "status">>) {
    priorityBucket.set(p.status, (priorityBucket.get(p.status) ?? 0) + 1);
  }

  // One shared rule, so the brief cannot contradict the number
  // printed directly above it on the same page. Its own arithmetic
  // used to count late keeps as successes, which is how B&B Electric
  // read "13 for 13, a clean run" while their dashboard showed 62%.
  const quarterSummary = summarizeFollowThrough(quarterKeep, today);
  const quarterRate = quarterSummary.rate;

  const lines: string[] = [];
  lines.push(`Company: ${companyName}`);
  lines.push(`Today: ${today}`);
  if (openQuarter) {
    lines.push(
      `Quarter ${openQuarter.label} — follow-through: ${
        quarterRate === null ? "—" : `${quarterRate}%`
      } (on time ${quarterSummary.keptOnTime}, late ${
        quarterSummary.keptLate
      }, missed ${quarterSummary.missed}, overdue and still open ${
        quarterSummary.overdueOpen
      }).`
    );
  }
  lines.push("");
  lines.push(
    `Last 7 days — kept on time ${keptOnTime}, kept late ${keptLate}, missed ${missed}, still open ${stillOpen}.`
  );

  if (missedThisWeek.length > 0) {
    lines.push("");
    lines.push("Closed-late (missed) commitments this week, with the operator's stated reason:");
    for (const m of missedThisWeek.slice(0, 20)) {
      const who = m.owner_id ? nameById.get(m.owner_id) ?? "Unknown" : "Unassigned";
      const link = m.priority_id
        ? priorityTitleById.get(m.priority_id) ?? "(unlinked)"
        : "(operational)";
      const reason = m.missed_reason?.trim() || "(no reason)";
      lines.push(
        `- ${who} · ${m.description.trim()} · priority: ${link} · reason: "${reason}"`
      );
    }
  }

  const priorityBuckets: Array<[string, number]> = Array.from(
    priorityBucket.entries()
  );
  if (priorityBuckets.length > 0) {
    lines.push("");
    lines.push("Quarterly Priority statuses (open-quarter, non-archived):");
    for (const [status, count] of priorityBuckets) {
      lines.push(`- ${status}: ${count}`);
    }
  }

  return lines.join("\n");
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
