/**
 * scripts/seed-meridian-current.ts
 *
 * Brings the Meridian Construction Group demo up to today, so it reads
 * as a company in the middle of a good quarter whenever it is shown.
 * Rerun it whenever the demo has gone stale (Jason, 2026-12-03).
 *
 *   npm run seed:meridian-current              # dry run: prints the plan
 *   npm run seed:meridian-current -- --apply   # writes
 *
 * Everything is dated from TODAY in the company's time zone:
 *   - quarters: the current one open, every earlier one closed
 *   - focus areas and this year's goals, rebuilt
 *   - last quarter's priorities (closed out, nearly all complete) and
 *     this quarter's (two complete, four on track, one behind)
 *   - 13 weeks of commitments on those priorities, about nine in ten
 *     kept on time
 *   - 13 weeks of scorecard entries, improving and mostly on target
 *   - six weekly leadership meetings (the last six Mondays), each a
 *     transcript in scripts/fixtures/meridian/ put through the REAL
 *     analysis (summary, commitments, issues, facilitation score), so
 *     the meeting pages show what the app actually produces. They are
 *     written to score higher week by week.
 *   - the issues those meetings raised: resolved for the first five,
 *     the last meeting's still open
 *
 * What it replaces: Meridian's quarters' status, focus areas, goals,
 * priorities, commitments, issues, meetings (with their analyses),
 * headlines and check-in notes, and the scorecard entries of the last
 * 13 weeks. What it leaves alone: people, foundation, the chart and its
 * measures (two directions corrected, below), strengths, Aimee's
 * conversations and memories, and every other company.
 *
 * Side effects of the analysis, checked: the weekly meeting email and
 * the "meeting ready" webhook only fire in Vercel production, so a
 * local run sends neither. The analytics key is cleared below so the
 * demo's meetings are not counted as product use.
 *
 * Targets the database NEXT_PUBLIC_SUPABASE_URL names (production, as
 * every seed script here). Cost: six real meeting analyses.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { runWithInstance } from "@/lib/instances/context";
import { analyzeMeeting } from "@/lib/transcripts/analyze";
import type { InstanceConfig } from "@/lib/instances/types";
import { todayInTimezone, fridayOf } from "@/lib/dates";
import { readStoredRubric } from "@/lib/leadership/rubric/stored";
import { isEntryPoint } from "./lib/entry-point.ts";

for (const f of [".env.local"]) {
  try {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {}
}

const COMPANY_NAME = "Meridian Construction Group";
const MEETING_COUNT = 6;
const HISTORY_WEEKS = 13;

// ---- dates -------------------------------------------------------

type Ymd = string;

function addDays(iso: Ymd, days: number): Ymd {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekday(iso: Ymd): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday
}

type Quarter = { label: string; start: Ymd; end: Ymd };

function quarterOf(iso: Ymd): Quarter {
  const y = Number(iso.slice(0, 4));
  const q = Math.floor((Number(iso.slice(5, 7)) - 1) / 3); // 0..3
  const start = `${y}-${String(q * 3 + 1).padStart(2, "0")}-01`;
  const next = q === 3 ? `${y + 1}-01-01` : `${y}-${String(q * 3 + 4).padStart(2, "0")}-01`;
  return { label: `Q${q + 1} ${y}`, start, end: addDays(next, -1) };
}

// Deterministic, so a rerun on the same day writes the same shape.
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- content -----------------------------------------------------

type Status = "not_started" | "on_track" | "behind" | "complete" | "ongoing";

const SFAS = [
  {
    key: "negotiated",
    title: "Shift the Book to Negotiated & Repeat Work",
    description:
      "By the end of Year 3, at least 70% of Meridian's booked revenue comes from negotiated, design-build, or CM/GC contracts with owners who have hired us before or who selected us without a competitive bid. Our preconstruction team is embedded with owners 4 to 9 months ahead of shovel, and we walk away from hard-bid work that doesn't fit our profile. Our win rate on pursued negotiated work is above 50%, and average gross margin on completed jobs is 12.5% or better.",
    sponsor: "Dale Hutchins",
    status: "on_track" as Status,
  },
  {
    key: "bench",
    title: "Build the Superintendent Bench",
    description:
      "By the end of Year 3, Meridian has four field-tested superintendents who can each independently run a $4 to 6M project, plus two working foremen on a documented path to super. Every super can read their own job cost report and defend it in monthly WIP. Turnover among field leadership is under 10% a year, and no active project runs without a named super for more than five business days.",
    sponsor: "Marla Benavides",
    status: "on_track" as Status,
  },
  {
    key: "productivity",
    title: "Field Labor Productivity on Self-Perform",
    description:
      "By the end of Year 3, our self-perform carpentry crew delivers a labor productivity factor of 0.95 or better on 80% of jobs and a standalone gross margin of at least 18%. Foremen run weekly labor huddles on budgeted against earned hours, and self-perform includes door, frame and hardware installation across interior TI work.",
    sponsor: "Ray Coulter",
    status: "on_track" as Status,
  },
] as const;

function goals(year: number) {
  return [
    { key: "g_book", sfa: "negotiated", title: `Book $9M of negotiated and design-build work in ${year}`, owner: "Kelsey Draper", target: `${year}-12-15`, status: "on_track" as Status },
    { key: "g_repeat", sfa: "negotiated", title: "Land three new repeat-owner accounts committing to at least one project a year", owner: "Kelsey Draper", target: `${year}-12-31`, status: "on_track" as Status },
    { key: "g_preferred", sfa: "negotiated", title: "Get on the preferred-GC list for St. Luke's Health System and West Ada School District", owner: "Dale Hutchins", target: `${year}-12-31`, status: "on_track" as Status },
    { key: "g_foreman", sfa: "bench", title: "Promote one working foreman (Miguel) into a super-in-training role with a 12-month plan", owner: "Marla Benavides", target: `${year}-09-30`, status: "complete" as Status },
    { key: "g_super_finance", sfa: "bench", title: "Every superintendent completes documented financial training (job cost, WIP, fade) by year end", owner: "Priya Ramanathan", target: `${year}-12-15`, status: "on_track" as Status },
    { key: "g_turnover", sfa: "bench", title: "Keep field-leader voluntary turnover under 10% for the trailing 12 months", owner: "Marla Benavides", target: `${year}-12-31`, status: "on_track" as Status },
    { key: "g_plf", sfa: "productivity", title: `Hit a labor productivity factor of 0.95 or better on at least 5 of 7 self-perform scopes closed in ${year}`, owner: "Ray Coulter", target: `${year}-12-31`, status: "on_track" as Status },
    { key: "g_doors", sfa: "productivity", title: "Stand up a self-perform door, frame and hardware crew and run it on at least 3 TI jobs", owner: "Miguel Arredondo", target: `${year}-12-31`, status: "on_track" as Status },
    { key: "g_huddles", sfa: "productivity", title: "Weekly labor productivity huddles with earned-hours reporting on every active job", owner: "Ray Coulter", target: `${year}-12-31`, status: "ongoing" as Status },
  ];
}

type PrioritySeed = {
  goal: string;
  title: string;
  description: string;
  owner: string;
  status: Status;
  dueOffset: number; // days before the quarter's end
  commitments: string[];
};

// Last quarter: closed out, nearly all done.
const LAST_QUARTER: PrioritySeed[] = [
  { goal: "g_super_finance", title: "Finish the Procore financials migration on the remaining jobs and train the PMs", description: "Every active job forecasting in Procore, and every PM comfortable reading it.", owner: "Priya Ramanathan", status: "complete", dueOffset: 11,
    commitments: ["Migrate the Kuna retail center budget into Procore", "Run the Procore financials refresher with the three PMs", "Reconcile committed cost across all active jobs at month-end close", "Publish the one-page guide to reading the Procore forecast"] },
  { goal: "g_preferred", title: "Deliver a design-assist proposal for the St. Luke's Meridian clinic expansion", description: "A real design-assist proposal in front of St. Luke's facilities team.", owner: "Nathan Ostrow", status: "complete", dueOffset: 4,
    commitments: ["Walk the existing clinic with the facilities director", "Turn around the conceptual budget range with Kelsey", "Hold the scoping call with the MEP design-assist partners", "Send the design-assist proposal to St. Luke's project executive"] },
  { goal: "g_huddles", title: "Roll out the weekly earned-hours labor huddle on every active job", description: "The huddle Ray built running on every project, not just Ustick.", owner: "Ray Coulter", status: "ongoing", dueOffset: 11,
    commitments: ["Get Wes running the huddle on the Ustick job", "Walk the earned-hours sheet with Tomás before his Friday huddle", "Review three weeks of huddle data with Miguel and adjust the format"] },
  { goal: "g_foreman", title: "Fill the second carpenter role on Miguel's crew", description: "A second working carpenter behind Miguel to unlock self-perform capacity.", owner: "Marla Benavides", status: "complete", dueOffset: 11,
    commitments: ["Do the second-round interview with the returning carpenter candidate", "Get the signed offer out", "Set up the new carpenter's first week with Miguel"] },
  { goal: "g_foreman", title: "Publish written development plans for Miguel and Brooke", description: "A 12-month super track for Miguel and an 18-month PM track for Brooke, on paper and signed.", owner: "Dale Hutchins", status: "complete", dueOffset: 4,
    commitments: ["Draft Miguel's 12-month super track with Miguel", "Draft Brooke's PE-to-PM path with Brooke", "Walk both plans with Marla and Ray for edits", "Sign both plans with Miguel and Brooke"] },
  { goal: "g_book", title: "Rebuild the go/no-go checklist and use it on every pursuit over $1M", description: "A scored checklist so we stop chasing hard bids that don't fit us.", owner: "Nathan Ostrow", status: "complete", dueOffset: 18,
    commitments: ["Mark which of the last 18 months of bids we should have passed on", "Draft the go/no-go scoring rubric", "Walk the rubric with Dale and Kelsey for sign-off", "Score every pursuit over $1M with the checklist"] },
  { goal: "g_super_finance", title: "Complete last year's WIP and margin fade analysis and walk it with the leadership team", description: "Estimated against actual gross margin on last year's jobs, with the biggest fades understood.", owner: "Priya Ramanathan", status: "complete", dueOffset: 4,
    commitments: ["Pull final close numbers on last year's jobs", "Chart estimated against actual margin and find the three biggest fades", "Dig into the two biggest fade jobs with Curtis and Jenna", "Present the findings to the leadership team"] },
];

// This quarter: the story the six meetings tell.
const THIS_QUARTER: PrioritySeed[] = [
  { goal: "g_preferred", title: "Win the St. Luke's Meridian clinic expansion as a design-assist award", description: "Turn last quarter's proposal into a signed design-assist award.", owner: "Nathan Ostrow", status: "complete", dueOffset: 30,
    commitments: ["Run the interview rehearsal with Kelsey and Brooke", "Send St. Luke's the three owner references", "Answer the fee clarification questions", "Set up the kickoff with the St. Luke's facilities team"] },
  { goal: "g_huddles", title: "Earned-hours labor huddle running every week on all six active jobs", description: "Every active job holds a weekly huddle on budgeted against earned hours.", owner: "Ray Coulter", status: "on_track", dueOffset: 14,
    commitments: ["Start the huddle on the Caldwell school job", "Sit in on Tomás's Friday huddle", "Send the huddle roll-up to the leadership team", "Review the earned-hours trend with each super"] },
  { goal: "g_turnover", title: "Hire and onboard the superintendent for the Caldwell school project", description: "A named super running Caldwell, with a proper start alongside Wes.", owner: "Marla Benavides", status: "complete", dueOffset: 45,
    commitments: ["Make the offer to Garrett Lyle", "Set up Garrett's first two weeks shadowing Wes", "Check in with Garrett at the end of the first week", "Hand the Caldwell look-ahead to Garrett"] },
  { goal: "g_doors", title: "Run the new door, frame and hardware crew on its first two TI jobs", description: "Miguel's crew installs doors, frames and hardware on the Kuna retail TI and an Eagle dental office.", owner: "Ray Coulter", status: "on_track", dueOffset: 7,
    commitments: ["Confirm the hardware delivery for the Kuna TI", "Walk the Kuna punch list with Miguel", "Log the crew's earned hours on the Kuna TI", "Schedule the Eagle dental office start with Miguel"] },
  { goal: "g_foreman", title: "Miguel and Brooke working their signed development plans, with monthly check-ins", description: "The plans signed last quarter, put to work.", owner: "Dale Hutchins", status: "on_track", dueOffset: 7,
    commitments: ["Hold the monthly development check-in with Brooke", "Hold the monthly development check-in with Miguel", "Give Brooke the Kuna owner meeting to run"] },
  { goal: "g_super_finance", title: "Monthly WIP review with every PM, margin fade under one point on every active job", description: "Every PM walks their WIP with Priya each month, and no job fades more than a point.", owner: "Priya Ramanathan", status: "on_track", dueOffset: 7,
    commitments: ["Walk the WIP with Curtis", "Walk the WIP with Jenna and Andre", "Send the month-end WIP summary to Dale and Marla", "Set the year-end close schedule"] },
  { goal: "g_preferred", title: "Get on West Ada School District's prequalified GC list for next year's bond projects", description: "Prequalified in time to pursue next year's school bond work.", owner: "Kelsey Draper", status: "behind", dueOffset: 7,
    commitments: ["Send the prequalification packet to West Ada purchasing", "Follow up with West Ada purchasing on the packet", "Send the two school project sheets to the district"] },
];

// ---- scorecard ---------------------------------------------------
//
// The six values the meetings read out (oldest meeting first), and
// for the earlier weeks a start value to trend from. Each meeting
// reviews the week that ended the Friday before it.

type Series = { recent: Array<number | string>; from?: number; digits?: number };

const SCORECARD: Record<string, Series> = {
  "Gross margin on completed jobs (%)": { recent: [12.8, 13.1, 13.4, 13.6, 14.1, 14.3], from: 11.4, digits: 1 },
  "Labor Productivity Factor (PLF)": { recent: [0.93, 0.95, 1.04, 0.97, 0.98, 0.99], from: 0.86, digits: 2 },
  "% of projects with earned hours within 5% of estimate at completion": { recent: [78, 80, 81, 83, 84, 86], from: 70, digits: 0 },
  "% of active projects with zero escalations to Integrator per month": { recent: [83, 88, 92, 92, 94, 96], from: 76, digits: 0 },
  "Days Sales Outstanding (AR days)": { recent: [52, 50, 47, 46, 44, 43], from: 58, digits: 0 },
  "Toolbox talks delivered this week": { recent: [5, 6, 6, 6, 7, 6], from: 4, digits: 0 },
  "Near-miss reports logged this week": { recent: [3, 4, 3, 5, 4, 4], from: 2, digits: 0 },
  "TRIR (trailing 12 mo)": { recent: [1.42, 1.4, 1.38, 1.36, 1.31, 1.28], from: 1.58, digits: 2 },
  "Days without a recordable incident": { recent: [188, 195, 202, 209, 216, 223] }, // counts up by 7
  "Lost-time injury frequency rate (LTIFR)": { recent: [0, 0, 0, 0, 0, 0], from: 0, digits: 1 },
  "Payroll processed on-time": { recent: ["Yes", "Yes", "Yes", "Yes", "Yes", "Yes"] },
};

// Stored as higher-is-better by the first seed, which reads them
// backwards: a rising TRIR or AR days is bad news.
const LOWER_IS_BETTER = ["TRIR (trailing 12 mo)", "Days Sales Outstanding (AR days)"];

// ---- check-in notes (what the room shared), one per meeting week -----

const CHECKINS: string[][] = [
  ["Ray: the Ustick crew set the second-floor deck a day early.", "Nathan: the St. Luke's proposal went in on time.", "Priya: month-end closed in four days."],
  ["Marla: Garrett Lyle said yes to the Caldwell super role.", "Hank: six toolbox talks, every site.", "Kelsey: West Ada packet sent."],
  ["Nathan: the St. Luke's interview went well.", "Ray: Miguel's door crew finished the Kuna TI under hours.", "Brooke: first week in the leadership meeting."],
  ["Marla: huddles running on all six jobs.", "Curtis: Ustick slab poured and passed inspection.", "Hank: five near misses reported, people are speaking up."],
  ["Dale: St. Luke's award letter is in. Thank you, Nathan, Kelsey and Brooke.", "Priya: AR days down to 44.", "Ray: Garrett ran the Caldwell huddle on his own."],
  ["Brooke ran the numbers.", "Kelsey: a meeting with West Ada's construction manager is being requested.", "Priya: year-end close schedule is set."],
];

function tiptapBullets(lines: string[]) {
  return {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: lines.map((text) => ({
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        })),
      },
    ],
  };
}

// ---- main --------------------------------------------------------

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`ERROR: ${name} is required.`);
    process.exit(1);
  }
  return v;
}

// A failed write stops the run. Writes with no returned rows hand back
// null, which nothing reads; reads and inserts that select return rows.
async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<NonNullable<T>> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data as NonNullable<T>;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const url = required("NEXT_PUBLIC_SUPABASE_URL");
  const key = required("SUPABASE_SERVICE_ROLE_KEY");
  const anon = required("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (apply) required("ANTHROPIC_API_KEY");
  const db = createClient(url, key, { auth: { persistSession: false } });

  const company = await must(
    db.from("companies").select("id, name, timezone").eq("name", COMPANY_NAME).maybeSingle<{ id: string; name: string; timezone: string }>(),
    "company"
  );
  if (!company) throw new Error(`No "${COMPANY_NAME}" on ${url}.`);
  const C = company.id;
  const tz = company.timezone || "America/Boise";

  const today = todayInTimezone(tz).iso;
  const thisFriday = fridayOf(today);
  const quarter = quarterOf(today);
  const lastQuarter = quarterOf(addDays(quarter.start, -1));
  const year = Number(today.slice(0, 4));

  // The last six Mondays, oldest first (today counts if it is one).
  // The transcripts are Monday meetings ("see you next Monday").
  let lastMonday = today;
  while (weekday(lastMonday) !== 1) lastMonday = addDays(lastMonday, -1);
  const meetingDays = Array.from({ length: MEETING_COUNT }, (_, i) => addDays(lastMonday, -7 * (MEETING_COUNT - 1 - i)));
  // Scorecard weeks: the 13 Fridays ending with the one before the last meeting.
  const lastScoredFriday = addDays(lastMonday, -3);
  const scoreWeeks = Array.from({ length: HISTORY_WEEKS }, (_, i) => addDays(lastScoredFriday, -7 * (HISTORY_WEEKS - 1 - i)));
  // Commitment weeks: 13 Fridays ending this one.
  const commitWeeks = Array.from({ length: HISTORY_WEEKS }, (_, i) => addDays(thisFriday, -7 * (HISTORY_WEEKS - 1 - i)));

  const transcripts = meetingDays.map((_, i) =>
    readFileSync(path.join(process.cwd(), "scripts", "fixtures", "meridian", `week-${i + 1}.txt`), "utf8")
  );

  const people = await must(db.from("profiles").select("id, full_name").eq("company_id", C), "people");
  const personId = new Map(people.map((p: { id: string; full_name: string }) => [p.full_name, p.id]));
  for (const name of new Set([...SFAS.map((s) => s.sponsor), ...goals(year).map((g) => g.owner), ...LAST_QUARTER.map((p) => p.owner), ...THIS_QUARTER.map((p) => p.owner)])) {
    if (!personId.has(name)) throw new Error(`No profile named ${name} at ${COMPANY_NAME}.`);
  }

  const measures = await must(
    db.from("success_measures").select("id, description, value_type, target_direction").eq("company_id", C).eq("archived", false),
    "measures"
  );
  const scored = measures.filter((m: { description: string }) => SCORECARD[m.description]);

  console.log(`\n  database:   ${url}`);
  console.log(`  company:    ${company.name} (${tz}), today ${today}`);
  console.log(`  quarters:   ${lastQuarter.label} closed, ${quarter.label} open`);
  console.log(`  meetings:   ${meetingDays.join(", ")}`);
  console.log(`  scorecard:  ${scored.length} of ${measures.length} live measures, weeks ${scoreWeeks[0]} to ${scoreWeeks.at(-1)}`);
  console.log(`  commitments: weeks ${commitWeeks[0]} to ${commitWeeks.at(-1)}`);
  console.log(`  priorities: ${LAST_QUARTER.length} last quarter, ${THIS_QUARTER.length} this quarter`);
  if (!apply) {
    console.log(`\n  Dry run. Nothing written. Add --apply to write.\n`);
    return;
  }

  // ---- 1. clear the time-based layer ------------------------------
  // meetings-kind: every meeting of the demo company, both kinds, cleared for the rebuild.
  const oldMeetings = await must(db.from("meetings").select("id").eq("company_id", C), "meetings");
  await must(db.from("commitments").delete().eq("company_id", C), "clear commitments");
  await must(db.from("issues").delete().eq("company_id", C), "clear issues");
  await must(db.from("meeting_headlines").delete().eq("company_id", C), "clear headlines");
  await must(db.from("meeting_checkins").delete().eq("company_id", C), "clear check-ins");
  // meetings-kind: the ids read just above.
  if (oldMeetings.length) await must(db.from("meetings").delete().in("id", oldMeetings.map((m: { id: string }) => m.id)), "clear meetings");
  await must(db.from("priorities").delete().eq("company_id", C), "clear priorities");
  await must(db.from("annual_goals").delete().eq("company_id", C), "clear goals");
  await must(db.from("strategic_focus_areas").delete().eq("company_id", C), "clear focus areas");
  console.log(`  · cleared (${oldMeetings.length} meetings)`);

  // ---- 2. quarters -------------------------------------------------
  const quarterId = new Map<string, string>();
  const existingQ = await must(db.from("quarters").select("id, label, start_date").eq("company_id", C), "quarters");
  for (const q of existingQ) {
    if (q.start_date < quarter.start) await must(db.from("quarters").update({ status: "closed" }).eq("id", q.id), "close quarter");
    quarterId.set(q.label, q.id);
  }
  for (const [q, status] of [[lastQuarter, "closed"], [quarter, "open"]] as const) {
    if (quarterId.has(q.label)) {
      await must(db.from("quarters").update({ status, start_date: q.start, end_date: q.end }).eq("id", quarterId.get(q.label)!), "quarter");
    } else {
      const row = await must(
        db.from("quarters").insert({ company_id: C, label: q.label, start_date: q.start, end_date: q.end, status }).select("id").single<{ id: string }>(),
        "insert quarter"
      );
      quarterId.set(q.label, row.id);
    }
  }
  console.log(`  · quarters: ${quarter.label} open`);

  // ---- 3. focus areas, goals, priorities ---------------------------
  const sfaId = new Map<string, string>();
  for (const [i, s] of SFAS.entries()) {
    const row = await must(
      db.from("strategic_focus_areas").insert({ company_id: C, title: s.title, description: s.description, sponsor_id: personId.get(s.sponsor), status: s.status, sort_order: i }).select("id").single<{ id: string }>(),
      "focus area"
    );
    sfaId.set(s.key, row.id);
  }
  const goalId = new Map<string, string>();
  const goalSfa = new Map<string, string>();
  for (const [i, g] of goals(year).entries()) {
    const row = await must(
      db.from("annual_goals").insert({ company_id: C, sfa_id: sfaId.get(g.sfa), title: g.title, owner_id: personId.get(g.owner), target_date: g.target, status: g.status, sort_order: i }).select("id").single<{ id: string }>(),
      "goal"
    );
    goalId.set(g.key, row.id);
    goalSfa.set(g.key, sfaId.get(g.sfa)!);
  }
  type Prio = PrioritySeed & { id: string; q: Quarter };
  const prios: Prio[] = [];
  for (const [q, list] of [[lastQuarter, LAST_QUARTER], [quarter, THIS_QUARTER]] as const) {
    for (const [i, p] of list.entries()) {
      const row = await must(
        db.from("priorities").insert({
          company_id: C, quarter_id: quarterId.get(q.label), annual_goal_id: goalId.get(p.goal), // a goal or a focus area, never both
          title: p.title, description: p.description, owner_id: personId.get(p.owner), status: p.status,
          due_date: addDays(q.end, -p.dueOffset), sort_order: i,
        }).select("id").single<{ id: string }>(),
        "priority"
      );
      prios.push({ ...p, id: row.id, q });
    }
  }
  console.log(`  · ${SFAS.length} focus areas, ${goals(year).length} goals, ${prios.length} priorities`);

  // ---- 4. commitments on the priorities, 13 weeks ------------------
  const rand = mulberry32(Number(today.replaceAll("-", "")));
  const commitRows: Record<string, unknown>[] = [];
  for (const [wi, week] of commitWeeks.entries()) {
    for (const p of prios) {
      if (week < p.q.start || week > addDays(p.q.end, 6)) continue;
      if (rand() < 0.3) continue;
      const isThisWeek = week === thisFriday;
      const r = rand();
      let status: "open" | "kept_on_time" | "kept_late" = "kept_on_time";
      let completed: string | null = `${addDays(week, -1)}T22:00:00Z`;
      if (isThisWeek) {
        if (r < 0.6) { status = "open"; completed = null; }
      } else if (r < 0.03) {
        status = "open"; completed = null;
      } else if (r < 0.11) {
        status = "kept_late"; completed = `${addDays(week, 3)}T22:00:00Z`;
      }
      commitRows.push({
        company_id: C, priority_id: p.id, owner_id: personId.get(p.owner),
        description: p.commitments[wi % p.commitments.length], week_ending: week, due_date: week,
        status, completed_at: completed,
      });
    }
  }
  for (let i = 0; i < commitRows.length; i += 100) await must(db.from("commitments").insert(commitRows.slice(i, i + 100)), "commitments");
  console.log(`  · ${commitRows.length} commitments on priorities`);

  // ---- 5. scorecard ------------------------------------------------
  for (const d of LOWER_IS_BETTER) {
    await must(db.from("success_measures").update({ target_direction: "lower_is_better" }).eq("company_id", C).eq("description", d), "direction");
  }
  let entries = 0;
  for (const m of scored as Array<{ id: string; description: string; value_type: string }>) {
    const s = SCORECARD[m.description]!;
    await must(db.from("success_measure_entries").delete().eq("measure_id", m.id).gte("week_ending", scoreWeeks[0]), "clear entries");
    const older = HISTORY_WEEKS - s.recent.length;
    const rows = scoreWeeks.map((week, i) => {
      let value: number | string;
      if (i >= older) value = s.recent[i - older]!;
      else if (typeof s.recent[0] === "string") value = s.recent[0];
      else if (s.from === undefined) value = (s.recent[0] as number) - 7 * (older - i); // a day counter
      else {
        const first = s.recent[0] as number;
        const t = i / older;
        const wobble = (rand() - 0.5) * Math.abs(first - s.from) * 0.25;
        value = Number((s.from + (first - s.from) * t + wobble).toFixed(s.digits ?? 1));
      }
      return typeof value === "string"
        ? { company_id: C, measure_id: m.id, week_ending: week, value_text: value }
        : { company_id: C, measure_id: m.id, week_ending: week, value_number: value };
    });
    await must(db.from("success_measure_entries").insert(rows), "entries");
    entries += rows.length;
  }
  console.log(`  · ${entries} scorecard entries`);

  // ---- 6. meetings, through the real analysis ----------------------
  for (const feature of ["meeting_facilitation_review", "automated_commitment_tracking"]) {
    await must(db.from("company_features").upsert({ company_id: C, feature }, { onConflict: "company_id,feature", ignoreDuplicates: true }), `feature ${feature}`);
  }
  // The demo's meetings are filed under a source of Meridian's own,
  // PAUSED so no poller ever reads its folder (there is none). Made
  // here when missing, so the seed runs on any database, the dev clone
  // included; it used to borrow a coach's live source, which the dev
  // clone does not have.
  const DEMO_FOLDER = "meridian-demo-transcripts";
  let source = await must(
    db.from("transcript_sources").select("id").eq("company_id", C).eq("folder_id", DEMO_FOLDER).maybeSingle<{ id: string }>(),
    "demo transcript source"
  );
  if (!source) {
    source = await must(
      db.from("transcript_sources").insert({
        company_id: C, scope: "company", kind: "team", provider: "google_drive",
        folder_id: DEMO_FOLDER, folder_name: "Meridian demo (seeded, never polled)", status: "paused",
      }).select("id").single<{ id: string }>(),
      "create demo transcript source"
    );
  }

  const instance: InstanceConfig = {
    subdomain: "@",
    displayName: "Meridian demo refresh",
    supabaseUrl: url,
    supabaseAnonKey: anon,
    supabaseServiceKey: key,
    status: "active",
  };

  const meetingIds: string[] = [];
  for (const [i, day] of meetingDays.entries()) {
    const text = transcripts[i]!;
    const row = await must(
      // meetings-kind: a write, creating a team meeting.
      db.from("meetings").insert({
        company_id: C, source_id: source.id, kind: "team",
        provider_file_id: `meridian-demo-week-${i + 1}-${day}`,
        file_name: `${day} - Meridian Weekly Leadership Meeting`,
        meeting_title: "Meridian Weekly Leadership Meeting",
        content_hash: createHash("sha256").update(`${day}\n${text}`).digest("hex"),
        transcript_text: text, status: "pending",
        created_at: `${day}T15:00:00Z`,
      }).select("id").single<{ id: string }>(),
      "meeting"
    );
    meetingIds.push(row.id);
    process.stdout.write(`  · meeting ${i + 1} (${day}) analysing… `);
    await runWithInstance(instance, () => analyzeMeeting(row.id));

    const week = fridayOf(day);
    // The pipeline files a meeting's commitments under the week it RUNS
    // in. Put them in the meeting's week, and close the ones now past
    // their day the way this team does: nearly all on time.
    const made = await must(db.from("commitments").select("id, due_date").eq("source_meeting_id", row.id), "meeting commitments");
    for (const c of made as Array<{ id: string; due_date: string }>) {
      const patch: Record<string, unknown> = { week_ending: fridayOf(c.due_date < week ? week : c.due_date) };
      if (c.due_date < today) {
        const late = rand() < 0.08;
        patch.status = late ? "kept_late" : "kept_on_time";
        patch.completed_at = `${addDays(c.due_date, late ? 2 : 0)}T21:00:00Z`;
      }
      await must(db.from("commitments").update(patch).eq("id", c.id), "meeting commitment");
    }

    // The issues it raised: the last meeting's stay open, the rest were
    // worked through.
    const analysis = await must(
      // meetings-kind: the analysis of the team meeting this run just created.
      db.from("meeting_analyses").select("issues_json, facilitation_review_json").eq("meeting_id", row.id).single<{ issues_json: Array<{ title: string }> | null; facilitation_review_json: { rubric?: unknown } | null }>(),
      "analysis"
    );
    const last = i === meetingDays.length - 1;
    const issueRows = (analysis.issues_json ?? []).map((it, k) => ({
      company_id: C, title: it.title, source_meeting_id: row.id, rank: k,
      status: last ? "open" : "resolved",
      resolved_at: last ? null : `${addDays(day, k === 0 ? 0 : 3 + k)}T20:00:00Z`,
      resolved_in_meeting: !last && k === 0,
    }));
    if (issueRows.length) await must(db.from("issues").insert(issueRows), "issues");

    await must(db.from("meeting_checkins").insert({ company_id: C, week_ending: week, body: tiptapBullets(CHECKINS[i] ?? []) }), "check-in notes");
    const rubric = readStoredRubric(analysis.facilitation_review_json?.rubric);
    console.log(`done: ${made.length} commitments, ${issueRows.length} issues, score ${rubric ? `${rubric.total}/30` : "none"}`);
  }

  console.log(`\n  Latest meeting: /leadership/meetings/${meetingIds.at(-1)}\n`);
}

if (isEntryPoint(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
