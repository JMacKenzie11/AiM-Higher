import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

// WHO WAS MARKED PRESENT in a company's weekly meeting: the ticks on
// Run meeting's Check-in (meeting_attendance, 0290), one row per person
// per week, the week named by the Friday it ends on.
//
// Used for a meeting RECORDED on Run meeting (Jason, 2026-12-21): the
// recording and the ticks come from the same meeting, so the people
// ticked tell AssemblyAI how many voices to expect and tell the speaker
// mapping who could be speaking. Not for a transcript from a folder or
// Teams: that week's ticks may belong to a different meeting.
//
// Never throws: no list means the recording is handled as before.

export type CheckedIn = { id: string; full_name: string };

export function isRecordedMeeting(meeting: { provider_file_id?: string | null; kind?: string | null }): boolean {
  return (meeting.kind ?? "team") === "team" && (meeting.provider_file_id ?? "").startsWith("recording:");
}

export async function checkedInPeople(admin: SupabaseClient, companyId: string, weekEnding: string): Promise<CheckedIn[]> {
  try {
    const { data, error } = await admin
      .from("meeting_attendance")
      .select("profile_id, profiles:profile_id(full_name)")
      .eq("company_id", companyId)
      .eq("week_ending", weekEnding);
    if (error) throw new Error(error.message);
    return (data ?? [])
      .map((r: { profile_id: string; profiles: { full_name: string | null } | { full_name: string | null }[] | null }) => {
        const p = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles;
        return { id: r.profile_id, full_name: (p?.full_name ?? "").trim() };
      })
      .filter((p) => p.full_name.length > 0);
  } catch (err) {
    console.error(`[check-in] attendance read failed for ${companyId} ${weekEnding}:`, err);
    return [];
  }
}

// How many voices AssemblyAI should expect, from how many were ticked.
// At least two people talk in a meeting; at most everyone ticked plus
// two (somebody not ticked, a guest, the coach). Fewer than two ticked
// says nothing useful, so AssemblyAI decides for itself.
export function expectedSpeakers(checkedIn: number): { min: number; max: number } | null {
  if (checkedIn < 2) return null;
  return { min: 2, max: checkedIn + 2 };
}
