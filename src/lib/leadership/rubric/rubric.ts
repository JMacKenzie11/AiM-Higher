import type { CheckAnswer, CheckInput, RubricCheck, RubricPart, SectionKey } from "./types";
import { AGENDA_SECTIONS } from "./types";

// THE RUBRIC AS CHECKS.
//
// Version 2 (Jason, 2026-12-02). Version 1 was his AiMS-HQ Meeting
// Facilitation Rubric written out as ten parts and 62 checks, where a
// part reached a level only when every check at that level and below
// it was met. It scored real meetings low: one open check held a part
// down whatever was met above it, and most checks asked for "every"
// person, area or measure. Version 2 keeps the same ideas in six parts
// of four checks each. A part starts at 1 and gains a level for each
// check met, in any order, so the top is 5 (engine.ts).
//
// "Most" means more than half. "Every" is kept only where it is the
// discipline itself: each new commitment has an owner and a date, and
// each part of the agenda is covered.
//
// Where version 1's ideas went:
//   Positive check-in, acknowledgment        -> Connection
//   Headlines, Critical Success Factors      -> Updates and numbers
//   Goals and priorities, Operational        -> Commitments
//   Generative dialogue, Focus and decisions -> Solving issues
//   Meeting container, open questions        -> Curiosity and listening
//   Structure, Engagement                    -> Flow and energy
// Left out: walking every measure on the scorecard (flagging the
// off-track ones carries the idea), choosing the most important issue
// first, and high energy from everyone.
//
// A check with `false` as its last argument has no single moment to
// point to: it is about the whole meeting ("stayed on its agenda"), or
// about something not happening.
//
// Change a check or its wording here and nowhere else. A change that
// moves scores bumps RUBRIC_VERSION, so a stored score can always say
// which rubric gave it, and scripts/rescore-rubric.mts re-scores the
// meetings an older version scored.
//
// COPY RULES for `well` and `better` (both are shown to the team):
// plain English, no dashes standing in for punctuation, no gendered
// pronouns, and no person named as the cause of a gap. `better` is
// always a step forward, never a description of what went wrong.
export const RUBRIC_VERSION = 2;

// Does "By next meeting", the default when nobody named a day, count
// as a date for "every new commitment has a date"? Yes (Jason,
// 2026-11-27): a commitment due by the next meeting has a date.
export const DATE_RULE = { nextMeetingCountsAsDate: true } as const;

// Engagement. A person took a real part when they spoke at least this
// often and this much. Tuned by the eval (scripts/rubric-eval.mts).
export const ENGAGED_MIN_TURNS = 4;
export const ENGAGED_MIN_SHARE = 0.04;
// Below this many words in the whole meeting, a speaker label is a
// cough, a crosstalk fragment or a "thanks, bye", not an attendee.
export const ATTENDEE_MIN_WORDS = 25;
// "No one person does more than 65% of the talking" (the rubric names
// the facilitator; Jason, 2026-11-27: score how it was facilitated,
// not who did it).
export const TOP_SHARE_LIMIT = 0.65;

function ofTotal(n: number, m: number): string {
  return `${n} of ${m}`;
}

// Every item in a list met the test. An empty list does not apply.
function every<T>(items: T[], test: (t: T) => boolean): CheckAnswer {
  if (items.length === 0) return { met: true, na: true };
  const n = items.filter(test).length;
  return { met: n === items.length, detail: ofTotal(n, items.length) };
}

// More than half of a list met the test. An empty list does not apply.
function most<T>(items: T[], test: (t: T) => boolean): CheckAnswer {
  if (items.length === 0) return { met: true, na: true };
  const n = items.filter(test).length;
  return { met: n * 2 > items.length, detail: ofTotal(n, items.length) };
}

function judged(id: string, question: string, well: string, better: string, needsMoment = true): RubricCheck {
  return { id, source: "judge", kind: "judged", question, needsMoment, well, better };
}

function derived(
  id: string,
  source: "hq" | "count",
  answer: (input: CheckInput) => CheckAnswer,
  well: string,
  better: string
): RubricCheck {
  return { id, source, kind: "derived", answer, well, better };
}

// A judged answer, read inside a derived check.
function said(input: CheckInput, id: string): boolean {
  return input.obs.judged[id]?.met === true;
}

const SECTION_NAMES: Record<SectionKey, string> = {
  checkin: "Positive check-in",
  headlines: "Headlines",
  scorecard: "Scorecard",
  priorities: "Goals and priorities",
  issues: "Issues",
  commitments: "Commitments",
};

function sectionsCovered(input: CheckInput): number {
  return AGENDA_SECTIONS.filter((s) => input.obs.sections[s]).length;
}

export const RUBRIC: RubricPart[] = [
  {
    key: "connection",
    name: "Connection",
    covers: "A real check-in, wins celebrated, and people thanked for what they did.",
    checks: [
      judged(
        "checkin_real",
        "Did the meeting open with a check-in, where people shared something about themselves or their week that mattered to them, before getting into business?",
        "The meeting opened with a real check-in",
        "Open with a check-in where each person shares something that matters to them."
      ),
      derived(
        "checkin_most",
        "count",
        ({ obs, counts }) =>
          counts.attendees === 0
            ? { met: true, na: true }
            : {
                met: Math.min(obs.checkinSharers, counts.attendees) * 2 > counts.attendees,
                detail: ofTotal(Math.min(obs.checkinSharers, counts.attendees), counts.attendees),
              },
        "Most people shared in the check-in ({detail})",
        "Give each person a turn in the check-in ({detail} this week)."
      ),
      judged(
        "wins_celebrated",
        "Were wins or good actions acknowledged, by anyone, during the check-in or the meeting?",
        "Wins and good actions were celebrated",
        "Celebrate a win or a good action from the week."
      ),
      judged(
        "thanked_by_name",
        "Was at least one person thanked or acknowledged by name for a specific thing they did, or had a personal strength named, rather than only a general \"great job, team\"?",
        "Someone was thanked by name, or had a strength named",
        "Thank someone by name for the specific thing they did, or name a strength you saw."
      ),
    ],
  },
  {
    key: "updates",
    name: "Updates and numbers",
    covers: "Short headlines, and numbers that are in, understood, and flagged when off track.",
    checks: [
      // Asked every time; read only by headlines_most_areas.
      judged(
        "headlines_short",
        "Did updates stay short? Answer true unless an update ran on as a long story and nobody brought it back or moved it to Issues.",
        "Updates stayed short",
        "When an update becomes a long story, bring it back to the short version.",
        false
      ),
      // Asked every time; used only when the company has no functional
      // areas to check headlines against.
      judged(
        "headlines_most_said",
        "Did most of the people present give a headline or update on their area?",
        "Most people gave an update",
        "Hear a short headline from each area."
      ),
      derived(
        "headlines_most_areas",
        "hq",
        (input) => {
          const areas = input.facts.headlineAreas;
          const spoken = new Set(input.obs.headlineAreasSpoken);
          const heard: CheckAnswer =
            areas.length === 0
              ? { met: said(input, "headlines_most_said") }
              : most(areas, (a) => a.sentAhead || spoken.has(a.id));
          const short = said(input, "headlines_short");
          const parts = [heard.detail ? `${heard.detail} areas heard` : null, short ? null : "an update ran long"];
          return { met: heard.met && short, detail: parts.filter(Boolean).join("; ") || null };
        },
        "Short headlines from most areas, in the meeting or sent ahead ({detail})",
        "Keep headlines short, and hear from each area, asking anyone away to send theirs ahead ({detail})."
      ),
      derived(
        "numbers_updated",
        "hq",
        ({ facts }) => (facts.measures === null ? { met: true, na: true } : most(facts.measures, (m) => m.updated)),
        "The numbers were in before the meeting ({detail})",
        "Ask everyone to update their numbers before the meeting ({detail} this week)."
      ),
      judged(
        "data_meaning",
        "Did the team talk about what its numbers mean, what they show and why, rather than only reading them out or skipping them?",
        "The team talked about what the numbers mean",
        "For each number, ask what it is telling the team."
      ),
      // Used only when the company keeps no scorecard in AiMS HQ.
      judged(
        "off_track_flagged_said",
        "Was every number that was off track flagged so the team understood it, or moved to Issues? Answer true if nothing was off track.",
        "Off-track numbers were flagged",
        "Flag each off-track number, or move it to Issues.",
        false
      ),
      derived(
        "off_track_flagged",
        "hq",
        (input) => {
          if (input.facts.measures === null) return { met: said(input, "off_track_flagged_said") };
          const off = input.facts.measures.filter((m) => m.offTrack);
          return every(off, (m) => input.obs.measures[m.id]?.flagged === true);
        },
        "Off-track numbers were flagged or moved to Issues ({detail})",
        "Flag each off-track number, or move it to Issues ({detail} this week)."
      ),
    ],
  },
  {
    key: "commitments",
    name: "Commitments",
    covers: "Priorities given real time, goals and last week's commitments reviewed, and new commitments with an owner and a date.",
    checks: [
      judged(
        "priorities_worked",
        "Did the team spend time working on its goals or priorities, beyond a passing mention?",
        "The team gave its priorities real time",
        "Give the priorities real time in the meeting."
      ),
      derived(
        "goals_most",
        "count",
        ({ facts, obs }) => most(facts.goals, (g) => obs.goals[g.id]?.namedWithStatus === true),
        "Most goals were named with where they stand ({detail})",
        "Name each goal and say where it stands ({detail} this week)."
      ),
      derived(
        "prior_reviewed_most",
        "count",
        ({ facts, obs }) => {
          const reviewed = (c: { id: string }) => obs.priorCommitments[c.id]?.reviewed === true;
          const lists = [
            { name: "priority", items: facts.priorCommitments.filter((c) => c.linkedToPriority) },
            { name: "other", items: facts.priorCommitments.filter((c) => !c.linkedToPriority) },
          ].filter((l) => l.items.length > 0);
          if (lists.length === 0) return { met: true, na: true };
          // Most of each kind, so a full review of the operational list
          // does not hide the priority commitments.
          const answers = lists.map((l) => ({ name: l.name, a: most(l.items, reviewed) }));
          return {
            met: answers.every((x) => x.a.met),
            detail: answers.map((x) => `${x.name} ${x.a.detail}`).join(", "),
          };
        },
        "Most of last week's commitments were reviewed as done or not done ({detail})",
        "Review last week's commitments as done or not done, the priority ones first ({detail} this week)."
      ),
      derived(
        "new_complete",
        "hq",
        ({ facts }) => every(facts.newCommitments, (c) => c.hasOwner && c.dateNamed),
        "Every new commitment has an owner and a date ({detail})",
        "Give every new commitment an owner and a day before moving on ({detail} this week)."
      ),
    ],
  },
  {
    key: "issues",
    name: "Solving issues",
    covers: "Issues worked to a way forward, topics closed, and the meeting kept on its agenda.",
    checks: [
      judged(
        "issue_toward_solution",
        "Was at least one issue or opportunity talked through and worked toward a solution or a way forward?",
        "An issue was worked toward a way forward",
        "Take one issue all the way to a way forward."
      ),
      derived(
        "topics_half_closed",
        "count",
        ({ obs }) => {
          if (obs.topics.length === 0) return { met: true, na: true };
          const n = obs.topics.filter((t) => t.outcome !== "open").length;
          return { met: n * 2 >= obs.topics.length, detail: ofTotal(n, obs.topics.length) };
        },
        "Topics closed with an outcome ({detail})",
        "As each topic ends, ask how it closes: decided, a small group, or next week ({detail} this week)."
      ),
      judged(
        "issue_to_commitment",
        "Did a worked issue end with a commitment that someone owns?",
        "A worked issue ended with a commitment someone owns",
        "Close each worked issue with who is doing what, by when."
      ),
      judged(
        "on_agenda",
        "Did the meeting stay mostly on its agenda, with side topics parked for the right time? Answer true unless it drifted off topic or into politicking often.",
        "The meeting stayed on its agenda",
        "Keep to the agenda, and park what does not fit.",
        false
      ),
    ],
  },
  {
    key: "curiosity",
    name: "Curiosity and listening",
    covers: "Open questions, ideas heard before they are challenged, every voice invited, and issues reframed toward what the team wants.",
    checks: [
      judged(
        "open_questions",
        "Were at least some questions open (what, how, tell me more) and did they get people talking, rather than nearly all yes/no or logistics?",
        "Open questions got people talking",
        "Swap a yes/no question for one that starts with what or how."
      ),
      judged(
        "ideas_heard",
        "Were ideas generally heard and understood before being challenged or dismissed?",
        "Ideas were heard before they were challenged",
        "Say back what you heard before challenging an idea.",
        false
      ),
      judged(
        "everyone_invited",
        "Was dialogue encouraged from everyone, including quieter people?",
        "Quieter voices were invited in",
        "Invite a quieter voice in by name."
      ),
      judged(
        "reframed_or_values",
        "Was an issue reframed toward what the team wants, a possibility or an opportunity, or was an action or decision linked to the team's values, named out loud or clearly implied?",
        "The team looked toward what it wants, or linked a choice to its values",
        "Ask what better would look like, or link one choice to a team value out loud."
      ),
    ],
  },
  {
    key: "flow",
    name: "Flow and energy",
    covers: "Every part of the agenda covered, the talk shared, most of the team taking part, and a clear close.",
    checks: [
      derived(
        "sections_all",
        "count",
        (input) => {
          const n = sectionsCovered(input);
          return { met: n === AGENDA_SECTIONS.length, detail: ofTotal(n, AGENDA_SECTIONS.length) };
        },
        "Every part of the meeting was covered ({detail})",
        `Cover each part: ${AGENDA_SECTIONS.map((s) => SECTION_NAMES[s]).join(", ")}.`
      ),
      derived(
        "no_one_dominates",
        "count",
        ({ counts }) =>
          counts.speakers.length === 0
            ? { met: true, na: true }
            : {
                met: counts.topShare <= TOP_SHARE_LIMIT,
                detail: `${Math.round(counts.topShare * 100)}%`,
              },
        "The talking was shared; no one voice held the floor ({detail} at most)",
        "Leave more room for the team to talk (one voice held {detail} of it)."
      ),
      derived(
        "most_engaged",
        "count",
        ({ counts }) =>
          counts.attendees === 0
            ? { met: true, na: true }
            : { met: counts.engaged * 2 > counts.attendees, detail: ofTotal(counts.engaged, counts.attendees) },
        "Most of the team took a real part ({detail})",
        "Invite the quieter voices in ({detail} took a real part this week)."
      ),
      judged(
        "close_confirmed",
        "Did the meeting close by confirming decisions and commitments, or by pointing people to AiMS HQ to find them?",
        "The meeting closed by confirming what was agreed",
        "Close by confirming what was agreed, or point the team to AiMS HQ for it."
      ),
    ],
  },
];

// Judged checks that are only read by a derived check, as a fallback
// or a condition. They are asked, but not shown or scored on their
// own: the derived check carries the answer.
export const SUPPORTING_CHECKS = new Set(["headlines_short", "headlines_most_said", "off_track_flagged_said"]);

export function judgedChecks(): Array<Extract<RubricCheck, { kind: "judged" }>> {
  return RUBRIC.flatMap((p) => p.checks).filter(
    (c): c is Extract<RubricCheck, { kind: "judged" }> => c.kind === "judged"
  );
}
