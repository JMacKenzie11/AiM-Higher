import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentQuarter } from "@/lib/quarters/service";
import {
  addDays,
  formatWeekRange,
  thisFriday,
  todayInTimezone,
} from "@/lib/dates";
import { followThrough, loadCommitmentFacts } from "@/lib/facts/commitments";
import { isNeedsAttention } from "./needs-attention";
import { commitmentsPageWindow } from "./page-window";
import { loadLinkablePriorities, type LinkablePriority } from "./linkable-priorities";
import type {
  Commitment,
  Priority,
  Profile,
  Quarter,
} from "@/lib/types";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { getAssignablePeople } from "@/lib/people/assignable";

// --------------------------------------------------------------
// Shared row shapes for commitments pages.
// --------------------------------------------------------------

export type CommitmentWithOwner = Commitment & {
  owner: Pick<Profile, "id" | "full_name"> | null;
};

// Enriched commitment with the joined link + owner metadata that
// UI surfaces need to render without extra roundtrips. All three
// link meta fields are nullable; the DB constraint guarantees at
// most one of them is populated per row. LinkChip inspects all
// three and displays the first non-null.
export type CommitmentWithMeta = Commitment & {
  owner: Pick<Profile, "id" | "full_name" | "position"> | null;
  priority: Pick<Priority, "id" | "title"> | null;
  issue: { id: string; title: string; status: "open" | "resolved" } | null;
  functionalArea: { id: string; title: string } | null;
};

export type WeekGroup = {
  weekEnding: string;
  commitments: CommitmentWithMeta[];
};

// --------------------------------------------------------------
// The plan's action plans (Jason, 2026-12-05): every commitment under
// the priorities /plan is showing, in one read, for the action plan
// under each priority and for a priority's drawer. Same rows and same
// order as the priority page read one priority at a time: parked and
// deleted rows left out, earliest week first.
// --------------------------------------------------------------

export type PlanCommitments = {
  byPriority: Record<string, CommitmentWithMeta[]>;
  roster: Array<Pick<Profile, "id" | "full_name" | "position">>;
  todayIso: string;
  thisFriday: string;
};

export async function getPlanCommitments(
  companyId: string,
  priorities: Array<Pick<Priority, "id" | "title">>
): Promise<PlanCommitments> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const [{ data: company }, roster] = await Promise.all([
    supabase.from("companies").select("timezone").eq("id", companyId).maybeSingle<{ timezone: string }>(),
    getAssignablePeople(supabase, companyId),
  ]);
  const timezone = company?.timezone ?? "America/Anchorage";
  const { iso: todayIso } = todayInTimezone(timezone);

  const byPriority: Record<string, CommitmentWithMeta[]> = {};
  if (priorities.length === 0) {
    return { byPriority, roster, todayIso, thisFriday: thisFriday(timezone) };
  }

  const { data } = await supabase
    .from("commitments")
    .select("*")
    .in(
      "priority_id",
      priorities.map((p) => p.id)
    )
    .is("deleted_at", null)
    .is("parked_at", null)
    .order("week_ending", { ascending: true })
    .order("due_date", { ascending: true });

  const rosterById = new Map(roster.map((p) => [p.id, p]));
  const priorityById = new Map(priorities.map((p) => [p.id, { id: p.id, title: p.title }]));
  for (const row of (data ?? []) as Commitment[]) {
    const priority = row.priority_id ? priorityById.get(row.priority_id) : undefined;
    if (!priority) continue;
    (byPriority[priority.id] ??= []).push({
      ...row,
      owner: row.owner_id ? rosterById.get(row.owner_id) ?? null : null,
      priority,
      issue: null,
      functionalArea: null,
    });
  }
  return { byPriority, roster, todayIso, thisFriday: thisFriday(timezone) };
}

// --------------------------------------------------------------
// Quarter follow-through, from the facts layer (lib/facts), so this
// header and the dashboard read the same population and the same
// rule. It used to leave overdue open commitments and recurring weeks
// out, and read 94% where the dashboard read 88% for Meridian.
// --------------------------------------------------------------

export async function computeQuarterKeepRate(
  companyId: string,
  quarter: Pick<Quarter, "start_date" | "end_date">,
  todayIso: string
): Promise<number | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const rows = await loadCommitmentFacts(supabase, {
    companyId,
    window: { from: quarter.start_date, to: quarter.end_date },
  });
  return followThrough(rows, todayIso).rate;
}

// --------------------------------------------------------------
// /commitments page loader.
// --------------------------------------------------------------

export type CommitmentFilters = {
  owner: "all" | "me" | string;
  status: "all" | "open" | "kept" | "kept_late" | "missed";
  type: "all" | "strategic" | "operational";
};

export type CommitmentPriorWeek = {
  weekEnding: string;
  weekRange: string;
  keptOnTimeCount: number;
  keptLateCount: number;
  missedCount: number;
  keepRate: number | null;
  commitments: CommitmentWithMeta[]; // resolved-only; empty until expanded client-side
};

export type CommitmentsPageData = {
  timezone: string;
  todayIso: string;
  thisFriday: string;
  openQuarter: Quarter | null;
  priorityOptions: LinkablePriority[];
  functionalAreaOptions: Array<{ id: string; title: string }>;
  roster: Array<Pick<Profile, "id" | "full_name" | "position">>;
  // Single flat list: past-week still-open + this-week rows (open and
  // resolved), sorted overdue-open → upcoming-open → resolved. Weekly
  // grouping only surfaces in the collapsed prior-weeks section below.
  mainList: CommitmentWithMeta[];
  // Flat list of rows scheduled for a week AFTER this Friday — one
  // "Future weeks" section on the page so nothing a human deliberately
  // deferred (or the meeting-analyzer landed forward) can go invisible.
  // Sorted by due date so the soonest surfaces first.
  futureList: CommitmentWithMeta[];
  priorWeeks: CommitmentPriorWeek[];
  // Parking lot: commitments with parked_at set. Excluded from every
  // metric + weekly flow; rendered as its own section at the bottom
  // of the page so a user knows what's been set aside.
  parkedList: CommitmentWithMeta[];
  headerStats: {
    openThisWeek: number;
    needsAttentionCount: number;
    keepRateThisQuarter: number | null;
  };
};

function matchesFilters(
  commitment: Commitment,
  filters: CommitmentFilters,
  currentUserId: string
): boolean {
  // Owner
  if (filters.owner === "me") {
    if (commitment.owner_id !== currentUserId) return false;
  } else if (filters.owner !== "all") {
    if (commitment.owner_id !== filters.owner) return false;
  }

  // Status. The "kept" pill collapses kept_on_time + kept_late into
  // a single "did the work" filter — users want to see both kinds
  // together, not force a choice between the two.
  if (filters.status !== "all") {
    if (filters.status === "kept") {
      if (
        commitment.status !== "kept_on_time" &&
        commitment.status !== "kept_late"
      ) {
        return false;
      }
    } else if (commitment.status !== filters.status) {
      return false;
    }
  }

  // Type.
  //
  // "Operational" means "not strategic", i.e. carries no priority. It
  // does NOT mean "carries no link at all", and that distinction now
  // has two populations in it rather than one: functional-area-linked
  // commitments have always landed here, and issue-linked ones join
  // them as of 2026-09-14.
  //
  // Left as-is deliberately. Whether an issue-linked commitment is
  // "operational" is a question about what that word promises the
  // reader, and the answer would apply equally to the
  // functional-area rows that have sat in this bucket since 0143.
  // Changing it for one and not the other would make the filter less
  // coherent, not more. Flagged rather than decided here.
  if (filters.type === "strategic" && commitment.priority_id === null) return false;
  if (filters.type === "operational" && commitment.priority_id !== null) return false;

  return true;
}

export async function getCommitmentsPageData(
  companyId: string,
  currentUserId: string,
  filters: CommitmentFilters
): Promise<CommitmentsPageData> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  // ---- Wave 1: everything that needs only companyId ----------
  // Six reads with no dependency on each other. They used to run in a
  // line along with everything below, so the page paid eleven
  // sequential round trips for a graph that is three levels deep.
  // Ordering is preserved in the destructure, not in time.
  //
  // The parking lot belongs here and not with the other two
  // commitment reads: it has no date window at all (every row with
  // parked_at set), so unlike them it needs neither the quarter nor
  // the company's timezone.
  const [
    { data: company },
    openQuarter,
    roster,
    { data: fnRows },
    { data: parkedRows },
  ] = await Promise.all([
    supabase
      .from("companies")
      .select("timezone")
      .eq("id", companyId)
      .maybeSingle<{ timezone: string }>(),
    getCurrentQuarter(companyId),
    // Roster for owner filter + display and owner picker in the add
    // row. Pending users show up alongside active — an admin can
    // pre-assign commitments to someone who hasn't accepted their
    // invite yet. Includes the people assigned to work with this
    // company; see getAssignablePeople for what that replaced.
    getAssignablePeople(supabase, companyId),
    // Non-archived functions from the chart feed the link picker's
    // Functional Areas group.
    supabase
      .from("functions")
      .select("id, title")
      .eq("company_id", companyId)
      .eq("archived", false)
      .order("title"),
    // Parking lot: everything with parked_at set, no date window.
    // Displayed as its own muted section at the bottom of the page.
    supabase
      .from("commitments")
      .select("*")
      .eq("company_id", companyId)
      .is("deleted_at", null)
      .not("parked_at", "is", null)
      .order("parked_at", { ascending: false }),
  ]);

  const timezone = company?.timezone ?? "America/Anchorage";
  const { iso: todayIso } = todayInTimezone(timezone);
  const thisFri = thisFriday(timezone);

  const rosterById = new Map(roster.map((p) => [p.id, p]));

  const functionalAreaOptions = (fnRows ?? []) as Array<{
    id: string;
    title: string;
  }>;

  // Fetch commitments in a wide window: from the start of the open
  // quarter (or 12 weeks back if no open quarter) through 26 weeks
  // forward. Prior-week resolved rows before that window are
  // considered stale history for this page's purposes; the forward
  // side gives Future Weeks 6 months of headroom, plenty for the
  // AiMS weekly cadence without loading the world.
  // The window is shared with the daily reminder (page-window.ts), so
  // what a reminder counts is what this page shows.
  const { windowStart, windowEnd, strandedFloor } = commitmentsPageWindow(
    openQuarter?.start_date ?? null,
    thisFri
  );
  // Filter out soft-deleted and parked rows in every query — they
  // don't belong in any list, count, or metric on this page. Parked
  // rows come back through their own dedicated query below.
  //
  // ISSUE-LINKED COMMITMENTS ARE INCLUDED, as of 2026-09-14. They
  // used to be filtered out of every query on this page.
  //
  // WHY THEY WERE EXCLUDED: they have their own home on
  // Issues/Solutions, and showing them twice looked like
  // duplication.
  //
  // WHY THAT WAS WRONG: this page is the complete promise ledger for
  // a company — what was committed to, and what happened. A
  // commitment that is invisible here escapes the weekly reckoning
  // even though it counted everywhere the numbers were computed.
  // They have always been in the follow-through rate (the
  // company_follow_through view filters only deleted and parked),
  // in the weekly scorecard (maturity/scorers/execution.ts), and in
  // the coach's context — so the page that people actually READ was
  // the only place they did not appear. Somebody could be judged on
  // work they could not see listed.
  //
  // They are not duplicated so much as cross-referenced: each one
  // carries a "From issue" tag back to the issue it belongs to, the
  // same shape as the existing "From meeting" tag.
  // Also pull past-week still-open rows from BEFORE the window so the
  // "Needs attention" bucket never loses a row that fell off the edge.
  // Bounded to a one-year lookback so genuinely abandoned rows (open
  // commitments from 2024, forgotten but never resolved) don't grow
  // this fetch without limit — a stale row from more than 12 months
  // ago is history, not a "needs attention" today.

  // ---- Wave 2: everything that needed the quarter or the clock ----
  // The two commitment windows need windowStart, which comes from the
  // open quarter, and thisFri, which comes from the company's
  // timezone. The priority options need the quarter's id and the
  // quarter keep rate needs its date range. None of the four needs
  // any of the others.
  const [priorityOptions, { data: rawRows }, { data: strandedRows }, keepRateThisQuarter] =
    await Promise.all([
      // Open-quarter priorities feed the link picker's Priorities group.
      openQuarter
        ? loadOpenPriorityOptions(supabase, companyId, openQuarter.id)
        : Promise.resolve([] as LinkablePriority[]),
      supabase
        .from("commitments")
        .select("*")
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .is("parked_at", null)
        .gte("week_ending", windowStart)
        .lte("week_ending", windowEnd)
        .order("due_date", { ascending: true }),
      supabase
        .from("commitments")
        .select("*")
        .eq("company_id", companyId)
        .eq("status", "open")
        .is("deleted_at", null)
        .is("parked_at", null)
        .lt("week_ending", windowStart)
        .gte("week_ending", strandedFloor),
      // Still a separate query, though the reason it was one has
      // gone: it used to count issue-linked commitments that the
      // rows above filtered out, and now they are in both. It stays
      // separate because it spans the whole open quarter while the
      // rows above span a display window, so deriving one from the
      // other would quietly change what the rate measures.
      openQuarter
        ? computeQuarterKeepRate(companyId, openQuarter, todayIso)
        : Promise.resolve(null as number | null),
    ]);

  const allRows = [
    ...((rawRows ?? []) as Commitment[]),
    ...((strandedRows ?? []) as Commitment[]),
  ];

  // Enrich once; filter downstream. Include parked rows in the
  // meta lookups so the parking-lot section can render its own
  // chips without a second pass.
  const enrichSource = [...allRows, ...((parkedRows ?? []) as Commitment[])];
  const priorityIds = Array.from(
    new Set(
      enrichSource
        .map((r) => r.priority_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  const functionalAreaIds = Array.from(
    new Set(
      enrichSource
        .map((r) => r.functional_area_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  const issueIds = Array.from(
    new Set(
      enrichSource
        .map((r) => r.issue_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  // ---- Wave 3: the three lookups that need the rows --------------
  // Independent of each other; all wait only on the ids the rows
  // above carry. Issues joined the wave when this page started
  // showing issue-linked commitments — without the title there is
  // nothing for the "From issue" tag to say.
  const [{ data: prows }, { data: frows }, { data: irows }] = await Promise.all([
    priorityIds.length > 0
      ? supabase.from("priorities").select("id, title").in("id", priorityIds)
      : Promise.resolve({ data: [] as Priority[] }),
    functionalAreaIds.length > 0
      ? supabase.from("functions").select("id, title").in("id", functionalAreaIds)
      : Promise.resolve({ data: [] as Array<{ id: string; title: string }> }),
    issueIds.length > 0
      ? supabase.from("issues").select("id, title, status").in("id", issueIds)
      : Promise.resolve({
          data: [] as Array<{ id: string; title: string; status: string }>,
        }),
  ]);

  const priorityMap = new Map<string, Pick<Priority, "id" | "title">>();
  for (const row of (prows ?? []) as Priority[]) {
    priorityMap.set(row.id, { id: row.id, title: row.title });
  }
  const functionalAreaMap = new Map<string, { id: string; title: string }>();
  for (const row of (frows ?? []) as Array<{ id: string; title: string }>) {
    functionalAreaMap.set(row.id, row);
  }
  const issueMap = new Map<
    string,
    { id: string; title: string; status: "open" | "resolved" }
  >();
  for (const row of (irows ?? []) as Array<{
    id: string;
    title: string;
    status: "open" | "resolved";
  }>) {
    issueMap.set(row.id, row);
  }

  const enrich = (c: Commitment): CommitmentWithMeta => ({
    ...c,
    owner: c.owner_id ? rosterById.get(c.owner_id) ?? null : null,
    priority: c.priority_id ? priorityMap.get(c.priority_id) ?? null : null,
    // Populated now. This was hardcoded null while the page filtered
    // issue-linked rows out, and leaving it null once they are shown
    // would have rendered every one of them as unlinked — visible,
    // but lying about where it came from.
    issue: c.issue_id ? issueMap.get(c.issue_id) ?? null : null,
    functionalArea: c.functional_area_id
      ? functionalAreaMap.get(c.functional_area_id) ?? null
      : null,
  });

  // ---- Header stats (filter-independent so the shape of "what's open"
  // stays trustworthy regardless of what the user is looking at). ----
  const openThisWeek = allRows.filter(
    (c) => c.week_ending === thisFri && c.status === "open"
  ).length;
  // Same rule the page uses to fill the Needs attention section, so
  // the pill and the section count the same rows.
  const needsAttentionRaw = allRows.filter((c) =>
    isNeedsAttention(c, thisFri)
  );

  // ---- Filtered slices for display. ----
  const filtered = allRows.filter((c) =>
    matchesFilters(c, filters, currentUserId)
  );

  // Everything currently in play: past-week open (would've been "Needs
  // Attention") plus this-week open + resolved.
  //
  // SORTED BY DUE DATE, earliest first. It used to group by owner and
  // sort by date within each owner, which answers "what is Dana
  // carrying" — a useful question, but not the one this page is open
  // for. The list people read on a Monday is a queue, and a queue is
  // ordered by when things are due. Owner-grouping also buried the
  // most overdue row in the middle of the list whenever its owner's
  // name sorted late.
  //
  // Owner is the tie-break, so a day's worth of commitments still
  // reads as a tidy block per person rather than shuffling on every
  // load.
  const mainList = filtered
    .filter(
      (c) =>
        isNeedsAttention(c, thisFri) || c.week_ending === thisFri
    )
    .map(enrich)
    .sort(byDueThenOwner);

  // Future rows: everything week_ending > thisFri. In practice these
  // are all open (a resolved row dated in the future would be
  // strange), but we include any status so nothing hides regardless
  // of how it got there. Each row's due_date is visible in the UI,
  // so a single ascending list beats week-by-week grouping here.
  const futureList = filtered
    .filter((c) => c.week_ending > thisFri)
    .map(enrich)
    // Same order as the main list above, and now literally the same
    // comparator — this had the identical two lines written out.
    .sort(byDueThenOwner);

  // Prior-week groups contain ONLY resolved rows by definition — open
  // rows in past weeks live in Needs Attention above.
  const priorRows = filtered.filter(
    (c) => c.week_ending < thisFri && c.status !== "open"
  );
  const byWeek = new Map<string, CommitmentWithMeta[]>();
  for (const c of priorRows) {
    const bucket = byWeek.get(c.week_ending) ?? [];
    bucket.push(enrich(c));
    byWeek.set(c.week_ending, bucket);
  }

  const priorWeeks: CommitmentPriorWeek[] = Array.from(byWeek.entries())
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([weekEnding, commitments]) => {
      // Only resolved rows are listed here, so the rule gives the same
      // number the legacy one did; it goes through the rule anyway so
      // nothing on this page computes the rate itself.
      const summary = followThrough(commitments, todayIso);
      return {
        weekEnding,
        weekRange: formatWeekRange(weekEnding),
        keptOnTimeCount: summary.keptOnTime,
        keptLateCount: summary.keptLate,
        missedCount: summary.missed,
        keepRate: summary.rate,
        commitments,
      };
    });

  const parkedList = ((parkedRows ?? []) as Commitment[])
    .map(enrich)
    .sort((a, b) => {
      const aParked = a.parked_at ?? "";
      const bParked = b.parked_at ?? "";
      return aParked < bParked ? 1 : aParked > bParked ? -1 : 0;
    });

  return {
    timezone,
    todayIso,
    thisFriday: thisFri,
    openQuarter,
    priorityOptions,
    functionalAreaOptions,
    roster,
    mainList,
    futureList,
    priorWeeks,
    parkedList,
    headerStats: {
      openThisWeek,
      needsAttentionCount: needsAttentionRaw.length,
      keepRateThisQuarter,
    },
  };
}

// The open quarter's open priorities, grouped and A to Z: the one
// rule for every link picker (linkable-priorities.ts).
function loadOpenPriorityOptions(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  companyId: string,
  quarterId: string
): Promise<LinkablePriority[]> {
  return loadLinkablePriorities(supabase, companyId, quarterId);
}

// Sort by earliest due date, then owner. The order the main list
// reads in: a queue, oldest-due first, with each day's rows grouped
// by person so the block is still scannable.
function byDueThenOwner(a: CommitmentWithMeta, b: CommitmentWithMeta): number {
  if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
  return byOwnerThenDue(a, b);
}

// Sort by owner name, then earliest due date. Unassigned rows
// sink to the end so an assigned list doesn't get split by a null.
function byOwnerThenDue(a: CommitmentWithMeta, b: CommitmentWithMeta): number {
  const aName = a.owner?.full_name ?? "";
  const bName = b.owner?.full_name ?? "";
  // Empty string sorts last (unassigned to the bottom).
  if (aName === "" && bName !== "") return 1;
  if (bName === "" && aName !== "") return -1;
  const nameCmp = aName.localeCompare(bName, undefined, { sensitivity: "base" });
  if (nameCmp !== 0) return nameCmp;
  return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0;
}

// What a new commitment can be linked to, for a composer outside the
// Commitments page (Aimee's draft card): the same two groups as the
// page's link picker, open-quarter priorities and the chart's
// functions. Read under the caller's own session.
export async function getCommitmentLinkOptions(companyId: string): Promise<{
  priorityOptions: LinkablePriority[];
  functionalAreaOptions: Array<{ id: string; title: string }>;
}> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const [openQuarter, { data: fnRows }] = await Promise.all([
    getCurrentQuarter(companyId),
    supabase.from("functions").select("id, title").eq("company_id", companyId).eq("archived", false).order("title"),
  ]);
  return {
    priorityOptions: openQuarter ? await loadOpenPriorityOptions(supabase, companyId, openQuarter.id) : [],
    functionalAreaOptions: (fnRows ?? []) as Array<{ id: string; title: string }>,
  };
}
