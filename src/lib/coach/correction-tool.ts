import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { correctPageSummary, MAX_FIND, MAX_REPLACE } from "@/lib/transcripts/correct-summary";
import type { CoachTool } from "./tools";

// CORRECT A MEETING'S SUMMARY (Jason, 2026-12-03, 0338).
//
// The meeting page shows its summary as Aimee's, with "Did I get
// something wrong? Tell me and I'll fix it." This is how she fixes it.
//
// Two steps in one tool. Called with only the meeting's id, it returns
// the summary as the page shows it, so she can quote the exact words.
// Called with `find` and `replace`, it changes those words, which must
// appear exactly once (correct-summary.ts), through the definer
// function public.correct_meeting_page_summary as the CALLER: the
// database decides who may (system admin, the company's admin, its
// assigned coach, a switched-on portfolio admin), and refuses everyone
// else. The meeting is closed over to this company and to team
// meetings: a coaching call is never hers to read or change.
//
// She calls the second step only after the person has confirmed the
// exact change (the description says so, and docs/aimee-rules.md).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function makeCorrectSummaryTool(args: { companyId: string }): CoachTool {
  return {
    definition: {
      name: "correct_meeting_summary",
      description:
        "Correct the wording of a team meeting's summary, the one on its meeting page, when the person says something in it is wrong. " +
        "First call it with only meeting_id to get the summary exactly as the page shows it. " +
        "Then say back the change you will make (the words now, and the words instead) and ask them to confirm. " +
        "Only after they confirm, call it again with find (words copied exactly from the summary, appearing once) and replace. " +
        "Change only what they said was wrong. The meeting_id is the open meeting's id from current_page, or one from recent_meetings.",
      input_schema: {
        type: "object",
        properties: {
          meeting_id: { type: "string" },
          find: { type: "string", description: `The exact words to change, copied from the summary. Up to ${MAX_FIND} characters.` },
          replace: { type: "string", description: `What replaces them. Up to ${MAX_REPLACE} characters.` },
          what_was_wrong: { type: "string", description: "In a few words, what the person said was wrong." },
        },
        required: ["meeting_id"],
      },
    },
    handler: async (input) => {
      const i = (input ?? {}) as { meeting_id?: unknown; find?: unknown; replace?: unknown; what_was_wrong?: unknown };
      const id = String(i.meeting_id ?? "").trim();
      if (!UUID.test(id)) return { status: "not_found", note: "That is not a meeting id." };
      const db = await createSupabaseServerClient(getCurrentInstanceConfig());
      // Read as the caller: RLS decides whether they can see it at all.
      const { data: meeting } = await db
        .from("meetings")
        .select("id")
        .eq("id", id)
        .eq("company_id", args.companyId)
        .eq("kind", "team")
        .maybeSingle();
      if (!meeting) return { status: "not_found", note: "That meeting's summary is not available." };
      // meetings-kind: keyed by the id the team-only read above found.
      const { data: analysis } = await db
        .from("meeting_analyses")
        .select("facilitation_review_json")
        .eq("meeting_id", id)
        .maybeSingle<{ facilitation_review_json: { page_summary?: unknown } | null }>();
      const current = analysis?.facilitation_review_json?.page_summary ?? null;
      if (!current) {
        return { status: "no_summary", note: "This meeting has no summary of that kind to correct." };
      }

      const find = typeof i.find === "string" ? i.find : "";
      const replace = typeof i.replace === "string" ? i.replace : "";
      if (!find) return { status: "summary", summary: current };

      const result = correctPageSummary(current, find, replace);
      if (!result.ok) {
        const why = {
          no_summary: "This meeting has no summary to correct.",
          empty: "Say which words to change.",
          too_long: "Change a shorter piece of the summary at a time.",
          not_found: "Those exact words are not in the summary. Read it again with only meeting_id and copy them exactly.",
          ambiguous: "Those words appear more than once. Copy a longer piece so it is clear which one to change.",
        }[result.reason];
        return { status: "not_changed", note: why };
      }

      const { error } = await db.rpc("correct_meeting_page_summary", {
        p_meeting_id: id,
        p_expected: current,
        p_summary: result.summary,
        p_note: typeof i.what_was_wrong === "string" ? i.what_was_wrong.slice(0, 500) : "",
      });
      if (error) {
        if (error.code === "42501") {
          return {
            status: "not_allowed",
            note: "Only the company's admins and its coach can correct a meeting summary. Suggest they ask one of them, and say what to change.",
          };
        }
        if (error.code === "40001") {
          return { status: "changed_meanwhile", note: "The summary changed since you read it. Read it again and check the change still applies." };
        }
        return { status: "failed", note: "The correction could not be saved. Ask them to try again in a moment." };
      }
      return {
        status: "corrected",
        note: "Saved. Tell them it is fixed, and that refreshing the meeting page shows it.",
      };
    },
  };
}
