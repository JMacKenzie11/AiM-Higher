import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentQuarter } from "@/lib/quarters/service";
import { addDays, thisFriday, todayInTimezone } from "@/lib/dates";
import {
  followThrough,
  followThroughBy,
  loadCommitmentFacts,
} from "@/lib/facts/commitments";
import type {
  Commitment,
  Priority,
  Profile,
} from "@/lib/types";
import type { KeepRateBar } from "@/components/charts/KeepRateBarChart";
import { getCurrentInstanceConfig } from "@/lib/instances/current";

// Roster + person-scorecard read models — Section 8.6.

export type PeopleRosterRow = Profile & {
  openCount: number;
  keepRate: number | null; // 0-100 across the open quarter
  // True when this person is on the roster through a
  // portfolio_assignments row rather than through company_id.
  //
  // It changes exactly one thing in the UI, and it is not their
  // standing: Delete on their row ends the ASSIGNMENT. The roster's
  // ordinary Delete calls auth.admin.deleteUser, which would take
  // their account off the instance and every other company on it,
  // and that is not what a company admin tidying their team means.
  viaAssignment: boolean;
  // For someone here through an assignment: whether a system admin
  // switched it on as company admin (0245). Off, they are on the team
  // and own their work; on, they are this company's admin.
  assignedAsAdmin: boolean;
};

export type PeopleRoster = {
  people: PeopleRosterRow[];
};

export async function getPeopleRoster(
  companyId: string
): Promise<PeopleRoster> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  // The company's own people, plus any portfolio admin who holds an
  // assignment to it. A portfolio admin only takes company-admin
  // rights where they mean to do the work, so in that company they
  // are a colleague and belong on the page that lists colleagues.
  //
  // GUIDES ARE NOT HERE, deliberately. They appear on the company's
  // admin page under Assigned access (spec §1a, decision 9), because
  // an engagement is a different thing from membership. They can
  // still own commitments (decision 10); being assignable and being
  // on the team are separate questions.
  //
  // The open counts and the keep rates are read alongside the roster:
  // they need the company and nothing the roster reads. This was nine
  // reads one after another.
  const [
    { data: profiles },
    { data: assignmentRows },
    { data: openRows },
    keepRateByOwner,
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("*")
      .eq("company_id", companyId)
      .order("full_name"),
    supabase
      .from("portfolio_assignments")
      .select("portfolio_admin_id, acts_as_company_admin")
      .eq("company_id", companyId),
    // "Open" counts EVERY still-open commitment for the person (not
    // just this-week), matching the dashboard's read of the same signal.
    supabase
      .from("commitments")
      .select("owner_id")
      .eq("company_id", companyId)
      .eq("status", "open")
      .is("deleted_at", null)
      .is("parked_at", null),
    keepRatesForOpenQuarter(supabase, companyId),
  ]);

  const members = (profiles ?? []) as Profile[];
  const adminAssigned = new Set(
    ((assignmentRows ?? []) as Array<{ portfolio_admin_id: string; acts_as_company_admin?: boolean | null }>)
      .filter((r) => r.acts_as_company_admin === true)
      .map((r) => r.portfolio_admin_id)
  );
  const assignedIds = (
    (assignmentRows ?? []) as Array<{ portfolio_admin_id: string }>
  )
    .map((r) => r.portfolio_admin_id)
    .filter((id) => !members.some((m) => m.id === id));

  // Read through the caller's own client: profiles_select_assigned
  // (0204) decides. A caller who cannot see them gets the members
  // alone, which is the list this function returned before.
  const assigned: Profile[] = assignedIds.length
    ? (((
        await supabase
          .from("profiles")
          .select("*")
          .in("id", assignedIds)
          .order("full_name")
      ).data ?? []) as Profile[])
    : [];

  const assignedSet = new Set(assigned.map((p) => p.id));
  const roster = [...members, ...assigned];

  const openByOwner = new Map<string, number>();
  for (const row of (openRows ?? []) as Pick<Commitment, "owner_id">[]) {
    // Person open-count skips unassigned rows — they show under the
    // "Unassigned" section on /commitments and roll up at the
    // company level, not any individual's page.
    if (!row.owner_id) continue;
    openByOwner.set(row.owner_id, (openByOwner.get(row.owner_id) ?? 0) + 1);
  }

  const people: PeopleRosterRow[] = roster.map((profile) => ({
    ...profile,
    openCount: openByOwner.get(profile.id) ?? 0,
    keepRate: keepRateByOwner.get(profile.id) ?? null,
    viaAssignment: assignedSet.has(profile.id),
    assignedAsAdmin: assignedSet.has(profile.id) && adminAssigned.has(profile.id),
  }));

  return { people };
}

// Follow-through for the open quarter, per person, from the facts
// layer: the same population as the person's own page. This used to
// count only commitments under an open-quarter priority, deleted and
// parked ones included, so the list and the page disagreed (Ray read
// 92% here and 86% there), and someone whose work was all operational
// showed "—".
async function keepRatesForOpenQuarter(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  companyId: string
): Promise<Map<string, number | null>> {
  const keepRateByOwner = new Map<string, number | null>();
  const [openQuarter, { data: company }] = await Promise.all([
    getCurrentQuarter(companyId),
    supabase
      .from("companies")
      .select("timezone")
      .eq("id", companyId)
      .maybeSingle<{ timezone: string | null }>(),
  ]);
  if (!openQuarter) return keepRateByOwner;
  const todayIso = todayInTimezone(company?.timezone ?? "America/Anchorage").iso;
  const rows = await loadCommitmentFacts(supabase, {
    companyId,
    window: { from: openQuarter.start_date, to: openQuarter.end_date },
  });
  for (const [ownerId, summary] of followThroughBy(rows, (r) => r.owner_id, todayIso)) {
    keepRateByOwner.set(ownerId, summary.rate);
  }
  return keepRateByOwner;
}

// ================ Person scorecard ================

export type PersonCommitmentRow = Commitment & {
  priority: Pick<Priority, "id" | "title"> | null;
};

export type PersonWeekGroup = {
  weekEnding: string;
  commitments: PersonCommitmentRow[];
};

export type PersonScorecard = {
  profile: Profile;
  company: { id: string; name: string; timezone: string };
  stats: {
    keepRate: number | null;
    keptOnTimeCount: number;
    keptLateCount: number;
    missedCount: number;
    // Open and past due, counting against the rate.
    overdueCount: number;
  };
  keepRateTrend: KeepRateBar[];
  openCommitments: PersonCommitmentRow[];
  history: PersonWeekGroup[];
  todayIso: string; // for "past due" comparisons
};

// viewerCompanyId: the company the page is being viewed in. It scores
// someone with no company of their own, a portfolio admin on the Team
// list through an assignment (0348, 0349), in that company, where
// they own their work. Anyone with a company is scored in it.
export async function getPersonScorecard(
  personId: string,
  viewerCompanyId: string | null = null
): Promise<PersonScorecard | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", personId)
    .maybeSingle<Profile>();
  if (!profile) return null;
  const companyId = profile.company_id ?? viewerCompanyId;
  if (!companyId) return null;

  const { data: companyRow } = await supabase
    .from("companies")
    .select("id, name, timezone")
    .eq("id", companyId)
    .maybeSingle<{ id: string; name: string; timezone: string }>();
  if (!companyRow) return null;

  const openQuarter = await getCurrentQuarter(companyId);
  const timezone = companyRow.timezone ?? "America/Anchorage";
  const today = todayInTimezone(timezone).iso;
  const thisFri = thisFriday(timezone);

  // Quarter stats and the 12-week trend, from the facts layer: the
  // same population and rule as the People list, the dashboard and
  // Aimee. Recurring weeks count; deleted and parked rows do not
  // (without that, Casey's page in production on 2026-10-02 listed
  // five deleted commitments the Commitments page did not show).
  const trendWeeks: string[] = [];
  for (let i = 11; i >= 0; i -= 1) {
    trendWeeks.push(addDays(thisFri, -7 * i));
  }
  const oldestWeek = trendWeeks[0];
  const [quarterRows, trendRows] = await Promise.all([
    openQuarter
      ? loadCommitmentFacts(supabase, {
          companyId,
          window: { from: openQuarter.start_date, to: openQuarter.end_date },
          ownerIds: [personId],
        })
      : Promise.resolve([]),
    loadCommitmentFacts(supabase, {
      companyId,
      window: { from: oldestWeek, to: thisFri },
      ownerIds: [personId],
    }),
  ]);
  const quarter = followThrough(quarterRows, today);
  const keepRate = quarter.rate;
  const keptOnTimeCount = quarter.keptOnTime;
  const keptLateCount = quarter.keptLate;
  const missedCount = quarter.missed;
  const overdueCount = quarter.overdueOpen;

  const trendByWeek = followThroughBy(trendRows, (row) => row.week_ending, today);
  const keepRateTrend: KeepRateBar[] = trendWeeks.map((week) => ({
    weekEnding: week,
    keepRate: trendByWeek.get(week)?.rate ?? null,
    isCurrentWeek: week === thisFri,
  }));

  // Open commitments (all-time, still open), in this company only: a
  // portfolio admin owns work in each company it is switched on for,
  // and this page is one company's (the facts above say the same).
  const { data: openRows } = await supabase
    .from("commitments")
    .select("*")
    .eq("company_id", companyId)
    .eq("owner_id", personId)
    .eq("status", "open")
    .is("deleted_at", null)
    .is("parked_at", null)
    .order("due_date", { ascending: true });
  const openCommitments = (openRows ?? []) as Commitment[];

  // History — all NON-open commitments for this person, grouped by
  // week descending. Also includes the still-open history rows from
  // earlier weeks so the timeline is complete. We render the "open"
  // ones separately, so we exclude them here.
  const { data: historyRows } = await supabase
    .from("commitments")
    .select("*")
    .eq("company_id", companyId)
    .eq("owner_id", personId)
    .neq("status", "open")
    .is("deleted_at", null)
    .is("parked_at", null)
    .order("week_ending", { ascending: false })
    .order("created_at", { ascending: true });
  const historyCommitments = (historyRows ?? []) as Commitment[];

  // Priority titles for all rows we're rendering.
  const allIds = Array.from(
    new Set([
      ...openCommitments.map((c) => c.priority_id),
      ...historyCommitments.map((c) => c.priority_id),
    ])
  );
  const priorityById = new Map<string, Pick<Priority, "id" | "title">>();
  if (allIds.length > 0) {
    const { data: pRows } = await supabase
      .from("priorities")
      .select("id, title")
      .in("id", allIds);
    for (const row of (pRows ?? []) as Pick<Priority, "id" | "title">[]) {
      priorityById.set(row.id, row);
    }
  }

  function enrich(commitment: Commitment): PersonCommitmentRow {
    return {
      ...commitment,
      priority: commitment.priority_id
        ? priorityById.get(commitment.priority_id) ?? null
        : null,
    };
  }

  const enrichedOpen = openCommitments.map(enrich);

  // Group history by week_ending desc.
  const grouped = new Map<string, PersonCommitmentRow[]>();
  for (const commitment of historyCommitments) {
    if (!grouped.has(commitment.week_ending)) {
      grouped.set(commitment.week_ending, []);
    }
    grouped.get(commitment.week_ending)!.push(enrich(commitment));
  }
  const history: PersonWeekGroup[] = Array.from(grouped.entries()).map(
    ([weekEnding, commitments]) => ({ weekEnding, commitments })
  );

  return {
    profile,
    company: companyRow,
    stats: {
      keepRate,
      keptOnTimeCount,
      keptLateCount,
      missedCount,
      overdueCount,
    },
    keepRateTrend,
    openCommitments: enrichedOpen,
    history,
    todayIso: today,
  };
}
