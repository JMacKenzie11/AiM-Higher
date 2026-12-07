import { addDays, thisFriday } from "@/lib/dates";
import { describe, it, expect, beforeEach, vi } from "vitest";

// Attention-queue trigger tests. One test per condition per the DoD:
// scorecard drop, FTR low, FTR declining, facilitation low or
// insufficient, priority overdue, unrouted transcript.
//
// The Supabase client is mocked as a per-table dispatch so each test
// primes only the rows relevant to its trigger. loadCompanyScorecard
// (external module) is mocked so scorecard tests can dictate the
// current + prior snapshot values without setting up snapshots by
// hand.

const mocks = vi.hoisted(() => {
  // Each table returns a promise from the terminating call. Tests
  // set the resolved value per test via these spies.
  const companiesResult = vi.fn();
  const commitmentsResult = vi.fn();
  const quartersResult = vi.fn();
  const meetingsCompletedResult = vi.fn();
  const meetingsUnroutedResult = vi.fn();
  const aliasesResult = vi.fn();
  const prioritiesResult = vi.fn();
  const analysesResult = vi.fn();

  // Live scores only. The prior snapshot now arrives from a separate
  // batched loader rather than riding along inside the scorecard.
  const loadCompanyScorecardScores = vi.fn();
  const loadLatestOverallSnapshots = vi.fn();

  const supabase = {
    from(table: string) {
      if (table === "companies") {
        return {
          select: () => ({
            in: () => companiesResult(),
          }),
        };
      }
      if (table === "commitments") {
        return {
          select: () => ({
            in: () => ({
              gte: () => commitmentsResult(),
            }),
          }),
        };
      }
      if (table === "quarters") {
        return {
          select: () => ({
            in: () => ({
              eq: () => quartersResult(),
            }),
          }),
        };
      }
      if (table === "priorities") {
        return {
          select: () => ({
            in: () => ({
              lt: () => ({
                not: () => prioritiesResult(),
              }),
            }),
          }),
        };
      }
      if (table === "meetings") {
        return {
          select: () => ({
            in: (col: string) => {
              // Two shapes:
              //   .select(...).in("company_id", ids).eq("status", "complete").order()
              //   .select(...).eq("status", "unrouted")
              // The dispatch below picks based on which chain is called.
              if (col === "company_id") {
                return {
                  // .eq("kind", "team") then .eq("status", "complete") (0326).
                  eq: () => ({ eq: () => ({ order: () => meetingsCompletedResult() }) }),
                };
              }
              throw new Error("unexpected meetings filter col: " + col);
            },
            // .eq("status", "unrouted").eq("kind", "team") (0326).
            eq: () => ({ eq: () => meetingsUnroutedResult() }),
          }),
        };
      }
      if (table === "transcript_aliases") {
        return {
          select: () => ({
            in: () => aliasesResult(),
          }),
        };
      }
      if (table === "meeting_analyses") {
        return {
          select: () => ({
            in: () => analysesResult(),
          }),
        };
      }
      throw new Error("unmocked table: " + table);
    },
  };

  return {
    companiesResult,
    commitmentsResult,
    quartersResult,
    prioritiesResult,
    meetingsCompletedResult,
    meetingsUnroutedResult,
    aliasesResult,
    analysesResult,
    loadCompanyScorecardScores,
    loadLatestOverallSnapshots,
    supabase,
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => mocks.supabase,
}));

// The follow-through rows come from the facts layer (lib/facts); its
// loader is tested there. The rule and the windows stay real here.
vi.mock("@/lib/facts/commitments", () => ({
  loadCommitmentFacts: async () => (await mocks.commitmentsResult()).data,
}));

vi.mock("@/lib/maturity/service", () => ({
  loadCompanyScorecardScores: mocks.loadCompanyScorecardScores,
  loadLatestOverallSnapshots: mocks.loadLatestOverallSnapshots,
}));

function fact(week_ending: string, status: string, due_date: string | null = week_ending) {
  return { status, due_date, week_ending, owner_id: null, occurrence: false };
}

// A discipline score for the fixtures below. The trigger reads these
// rows, not the rolled-up overall.
function disc(key: string, score: number | null) {
  return { key, score, breakdown: {} };
}

function primeNoTriggers() {
  mocks.companiesResult.mockResolvedValue({
    data: [{ id: "co_1", name: "Acme" }],
  });
  mocks.commitmentsResult.mockResolvedValue({ data: [] });
  mocks.quartersResult.mockResolvedValue({ data: [] });
  mocks.prioritiesResult.mockResolvedValue({ data: [] });
  mocks.meetingsCompletedResult.mockResolvedValue({ data: [] });
  mocks.meetingsUnroutedResult.mockResolvedValue({ data: [] });
  mocks.aliasesResult.mockResolvedValue({ data: [] });
  mocks.analysesResult.mockResolvedValue({ data: [] });
  // Both sides carry real discipline rows. The scorecard_dropped
  // trigger compares them over the disciplines they share, so an
  // empty array on either side means "nothing comparable" rather than
  // "no change" — see compareOverall.
  mocks.loadCompanyScorecardScores.mockResolvedValue({
    companyId: "co_1",
    computedAt: "2026-01-01",
    overall: { score: 7, disciplinesCounted: 2 },
    disciplines: [disc("foundation", 7), disc("chart", 7)],
  });
  mocks.loadLatestOverallSnapshots.mockResolvedValue(
    new Map([
      [
        "co_1",
        {
          date: "2025-12-01",
          score: 7,
          scores: [disc("foundation", 7), disc("chart", 7)],
        },
      ],
    ])
  );
}

describe("computeAttentionForCompanies — per-trigger", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    primeNoTriggers();
  });

  it("clean baseline returns no rows", async () => {
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(rows).toEqual([]);
  });

  it("scorecard_dropped fires when current < last snapshot", async () => {
    mocks.loadCompanyScorecardScores.mockResolvedValueOnce({
      companyId: "co_1",
      computedAt: "2026-01-01",
      overall: { score: 5, disciplinesCounted: 2 },
      disciplines: [disc("foundation", 5), disc("chart", 5)],
    });
    mocks.loadLatestOverallSnapshots.mockResolvedValue(
      new Map([
        [
          "co_1",
          {
            date: "2025-12-01",
            score: 8,
            scores: [disc("foundation", 8), disc("chart", 8)],
          },
        ],
      ])
    );
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(rows).toHaveLength(1);
    expect(rows[0].triggers[0]).toEqual({
      kind: "scorecard_dropped",
      from: 8,
      to: 5,
      priorDate: "2025-12-01",
    });
  });

  it("scorecard_dropped does NOT fire on a discipline only the live score has", async () => {
    // The false alert this trigger was raising in production. The
    // stored snapshot covers foundation + chart because the cron could
    // not read entitlements; the live score adds a low `measures`,
    // which drags the raw overall from 8 down to 6.
    //
    // Measured on production 2026-09-08, this shape had four of eight
    // companies showing the queue's heaviest trigger with nothing
    // wrong. On the shared disciplines the company is flat.
    mocks.loadCompanyScorecardScores.mockResolvedValueOnce({
      companyId: "co_1",
      computedAt: "2026-01-01",
      overall: { score: 6, disciplinesCounted: 3 },
      disciplines: [
        disc("foundation", 8),
        disc("chart", 8),
        disc("measures", 2),
      ],
    });
    mocks.loadLatestOverallSnapshots.mockResolvedValue(
      new Map([
        [
          "co_1",
          {
            date: "2025-12-01",
            score: 8,
            scores: [
              disc("foundation", 8),
              disc("chart", 8),
              disc("measures", null),
            ],
          },
        ],
      ])
    );
    const { computeAttentionForCompanies } = await import("./attention");

    expect(await computeAttentionForCompanies(["co_1"])).toEqual([]);
  });

  it("ftr_low fires when follow-through over the last four weeks < threshold", async () => {
    // This week: 1 kept on time, 3 missed → 25% < 60%.
    const fri = thisFriday("America/Anchorage");
    mocks.commitmentsResult.mockResolvedValueOnce({
      data: [fact(fri, "kept_on_time"), ...Array.from({ length: 3 }, () => fact(fri, "missed"))],
    });
    const { computeAttentionForCompanies, FTR_THRESHOLD } = await import(
      "./attention"
    );
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(rows[0].triggers[0]).toEqual({
      kind: "ftr_low",
      rate: 25,
      threshold: FTR_THRESHOLD,
    });
  });

  it("ftr_low fires on overdue open commitments, which the old rule could not see", async () => {
    // 1 kept on time and 3 still open past their due date: 25%. By
    // completion time this read 100% and raised nothing.
    const fri = thisFriday("America/Anchorage");
    const lastWeek = addDays(fri, -7);
    mocks.commitmentsResult.mockResolvedValueOnce({
      data: [
        fact(lastWeek, "kept_on_time"),
        ...Array.from({ length: 3 }, () => fact(lastWeek, "open", addDays(lastWeek, -2))),
      ],
    });
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(rows[0].triggers[0]).toMatchObject({ kind: "ftr_low", rate: 25 });
  });

  it("ftr_declining fires when the last four weeks are below the four before (but neither below threshold)", async () => {
    // Four weeks before: 8 kept on time, 2 missed → 80%
    // Last four weeks: 7 kept on time, 3 missed → 70%
    const fri = thisFriday("America/Anchorage");
    const recent = addDays(fri, -7);
    const older = addDays(fri, -35);
    mocks.commitmentsResult.mockResolvedValueOnce({
      data: [
        ...Array.from({ length: 7 }, () => fact(recent, "kept_on_time")),
        ...Array.from({ length: 3 }, () => fact(recent, "missed")),
        ...Array.from({ length: 8 }, () => fact(older, "kept_on_time")),
        ...Array.from({ length: 2 }, () => fact(older, "missed")),
      ],
    });
    const { computeAttentionForCompanies } = await import("./attention");
    const result = await computeAttentionForCompanies(["co_1"]);
    expect(result[0].triggers[0]).toEqual({
      kind: "ftr_declining",
      from: 80,
      to: 70,
    });
  });

  it("facilitation_low fires when latest review overall < threshold", async () => {
    mocks.meetingsCompletedResult.mockResolvedValueOnce({
      data: [{ id: "m_1", company_id: "co_1" }],
    });
    mocks.analysesResult.mockResolvedValueOnce({
      data: [
        {
          meeting_id: "m_1",
          facilitation_review_json: {
            overall: 3,
            insufficient_transcript: false,
          },
        },
      ],
    });
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(rows[0].triggers.find((t) => t.kind === "facilitation_low"))
      .toEqual({ kind: "facilitation_low", overall: 3, meetingId: "m_1" });
  });

  it("facilitation_insufficient fires when latest review flagged insufficient", async () => {
    mocks.meetingsCompletedResult.mockResolvedValueOnce({
      data: [{ id: "m_1", company_id: "co_1" }],
    });
    mocks.analysesResult.mockResolvedValueOnce({
      data: [
        {
          meeting_id: "m_1",
          facilitation_review_json: {
            overall: null,
            insufficient_transcript: true,
          },
        },
      ],
    });
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(
      rows[0].triggers.find((t) => t.kind === "facilitation_insufficient")
    ).toEqual({ kind: "facilitation_insufficient", meetingId: "m_1" });
  });

  it("priority_overdue fires when a priority is > 14 days past due", async () => {
    mocks.quartersResult.mockResolvedValueOnce({
      data: [{ id: "q_1", company_id: "co_1" }],
    });
    const past = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    mocks.prioritiesResult.mockResolvedValueOnce({
      data: [
        {
          company_id: "co_1",
          due_date: past,
          status: "on_track",
          archived: false,
        },
      ],
    });
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    const trigger = rows[0].triggers.find((t) => t.kind === "priority_overdue");
    expect(trigger?.kind).toBe("priority_overdue");
    if (trigger && trigger.kind === "priority_overdue") {
      expect(trigger.count).toBe(1);
      expect(trigger.oldestDays).toBeGreaterThanOrEqual(29);
    }
  });

  it("unrouted_transcript fires when an unrouted meeting matches this company's alias", async () => {
    mocks.aliasesResult.mockResolvedValueOnce({
      data: [{ company_id: "co_1", alias: "acme" }],
    });
    mocks.meetingsUnroutedResult.mockResolvedValueOnce({
      data: [{ file_name: "Acme Meeting 2026-01-01.txt" }],
    });
    const { computeAttentionForCompanies } = await import("./attention");
    const rows = await computeAttentionForCompanies(["co_1"]);
    expect(rows[0].triggers.find((t) => t.kind === "unrouted_transcript"))
      .toEqual({ kind: "unrouted_transcript", count: 1 });
  });
});
