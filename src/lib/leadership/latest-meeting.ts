import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { readStoredRubric, type StoredRubric } from "@/lib/leadership/rubric/stored";
import { readPageSummary } from "@/lib/transcripts/page-summary";
import { scoreVideoFor, type ScoreVideo } from "@/lib/recap-video/score-video";

// THE LATEST MEETING, AT THE TOP OF MEETING SUMMARIES (Jason,
// 2026-11-29, option B of https://claude.ai/artifact/FiRp9rXYpTcE6mAiiAoTgt).
// The newest complete team meeting: its score and parts, the change on
// the meeting before, the score over the last six, a few counts, and its
// score video. Only what the meeting page already shows, so the two
// agree. No "try this next week": that stays on the meeting's page.

export type LatestMeeting = {
  id: string;
  title: string;
  createdAt: string;
  // Null when the facilitation feature is off, or the meeting was
  // analysed before the rubric.
  rubric: StoredRubric | null;
  previousValue: number | null;
  // Oldest first; only meetings with a rubric score.
  trend: Array<{ value: number; createdAt: string }>;
  counts: {
    attendees: number | null;
    spokeUp: number | null;
    decisions: number | null;
    issues: number | null;
    commitments: number;
  };
  video: ScoreVideo | null;
};

type ListRow = { id: string; meeting_title: string | null; file_name: string; status: string; created_at: string };

export const TREND_LENGTH = 6;

// Pure: which meetings feed the card. Newest first in, as the list is.
export function pickLatest<T extends { status: string }>(rows: readonly T[]): { latest: T | null; recent: T[] } {
  const complete = rows.filter((r) => r.status === "complete");
  return { latest: complete[0] ?? null, recent: complete.slice(0, TREND_LENGTH) };
}

// Pure: the trend, oldest first, from the recent meetings' rubric
// values (newest first, null where a meeting has none).
export function trendFrom(
  recent: ReadonlyArray<{ value: number | null; createdAt: string }>
): Array<{ value: number; createdAt: string }> {
  return recent
    .filter((r): r is { value: number; createdAt: string } => r.value !== null)
    .reverse();
}

export async function loadLatestMeeting(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  rows: readonly ListRow[],
  scoreOn: boolean
): Promise<LatestMeeting | null> {
  const { latest, recent } = pickLatest(rows);
  if (!latest) return null;
  const ids = recent.map((r) => r.id);
  const [analysesRes, createdRes, video] = await Promise.all([
    // meetings-kind: ids from the caller's team-only list.
    supabase
      .from("meeting_analyses")
      .select("meeting_id, facilitation_review_json, commitments_json")
      .in("meeting_id", ids),
    supabase
      .from("commitments")
      .select("id", { count: "exact", head: true })
      .eq("source_meeting_id", latest.id)
      .is("deleted_at", null),
    scoreVideoFor(supabase, latest.id),
  ]);
  const byId = new Map<string, { review: { rubric?: unknown; page_summary?: unknown } | null; extracted: number }>();
  for (const a of (analysesRes.data ?? []) as Array<{
    meeting_id: string;
    facilitation_review_json: { rubric?: unknown; page_summary?: unknown } | null;
    commitments_json: unknown[] | null;
  }>) {
    byId.set(a.meeting_id, {
      review: a.facilitation_review_json,
      extracted: Array.isArray(a.commitments_json) ? a.commitments_json.length : 0,
    });
  }
  const rubricOf = (id: string) => (scoreOn ? readStoredRubric(byId.get(id)?.review?.rubric) : null);
  const rubric = rubricOf(latest.id);
  const previous = recent[1] ? rubricOf(recent[1].id) : null;
  const summary = readPageSummary(byId.get(latest.id)?.review?.page_summary);
  // Commitments created from the meeting; with tracking off none are
  // created, so the ones the analysis drew out, as the meeting page does.
  const created = createdRes.count ?? 0;
  return {
    id: latest.id,
    title: latest.meeting_title ?? latest.file_name,
    createdAt: latest.created_at,
    rubric,
    previousValue: previous ? previous.value : null,
    trend: trendFrom(recent.map((r) => ({ value: rubricOf(r.id)?.value ?? null, createdAt: r.created_at }))),
    counts: {
      attendees: rubric ? rubric.talk.attendees : null,
      spokeUp: rubric ? rubric.talk.engaged : null,
      decisions: summary ? summary.decisions.length : null,
      issues: summary ? summary.issues.length : null,
      commitments: created > 0 ? created : byId.get(latest.id)?.extracted ?? 0,
    },
    video,
  };
}
