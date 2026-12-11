import { describe, it, expect, vi, beforeEach } from "vitest";

// analyzeMeeting end to end, with the database and the model faked.
//
// What this pins is the ORDER of things, which no unit test of a
// piece can: the analysis, the extraction and the facilitation review
// are all in flight before any of them returns, and when one of the
// two load-bearing calls fails, the meeting is marked failed with
// nothing written: no analysis row, no commitment.

// company_members (0348) stands in for the profiles read: the fake
// serves it from the profiles table, filtered to the company as before.
vi.mock("@/lib/people/members", () => ({
  companyMembers: (db: { from: (t: string) => { eq?: (c: string, v: string) => unknown } }, companyId: string) => {
    const q = db.from("profiles");
    return typeof q.eq === "function" ? q.eq("company_id", companyId) : q;
  },
}));

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  create: vi.fn(),
  facilitation: vi.fn(),
  weeklyEmail: vi.fn(async () => ({ sent: 0, failed: 0 })),
  writes: [] as Array<{ table: string; op: string; payload?: unknown }>,
  features: [] as string[],
  simplify: [] as string[],
  functions: [] as Array<{ id: string; title: string; lead_id: string | null }>,
  headlines: [] as Array<{ function_id: string; body: string }>,
  meetingKind: "team" as "team" | "coaching",
  profiles: [] as Array<Record<string, unknown>>,
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: h.create };
  },
}));
vi.mock("@/lib/ui/simplify", () => ({ simplifyOn: (name: string) => h.simplify.includes(name) }));
vi.mock("@/lib/instances/current", () => ({ getCurrentInstanceConfig: () => ({}) }));
vi.mock("@/lib/coach/usage", () => ({ logCoachTokenUsage: vi.fn(), usageLogger: () => () => {} }));
vi.mock("@/lib/meeting-email/send", () => ({ sendWeeklyMeetingEmail: h.weeklyEmail }));
vi.mock("@/lib/leadership/facilitation/analyze", () => ({ analyzeMeetingFacilitation: h.facilitation }));
vi.mock("@/lib/leadership/questions", () => ({
  generateMeetingQuestions: vi.fn(async () => ({ nextWeek: [], opened: [] })),
}));
vi.mock("./coverage", () => ({ checkCoverage: vi.fn(async () => ({ missed: [], checked: 0 })) }));
vi.mock("./speakers", async (orig) => ({
  ...(await orig<typeof import("./speakers")>()),
  mapSpeakers: vi.fn(async () => null),
}));

// A query builder that answers by table, and records every write.
function fakeDb() {
  const meeting = {
    id: "m1",
    company_id: "c1",
    status: "pending",
    transcript_text: "Pat: I will send the quote on Friday.",
    created_at: "2026-09-22T15:00:00Z",
    file_name: "weekly.txt",
    meeting_title: "Weekly",
    kind: h.meetingKind,
  };
  return {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let op = "select";
      const b: Record<string, unknown> = {};
      for (const m of ["select", "neq", "in", "order", "limit", "gte", "lte", "gt", "lt", "is"]) b[m] = () => b;
      b.eq = (k: string, v: unknown) => {
        filters[k] = v;
        return b;
      };
      for (const m of ["insert", "update", "delete"]) {
        b[m] = (payload?: unknown) => {
          op = m;
          h.writes.push({ table, op: m, payload });
          return b;
        };
      }
      const result = () => {
        if (op === "insert" && table === "commitments") return { data: [{ id: "c" }], error: null };
        if (op !== "select") return { data: null, error: null };
        if (table === "meetings") return { data: meeting, error: null };
        if (table === "companies") return { data: { name: "Fixture Co", timezone: "UTC" }, error: null };
        if (table === "company_features") {
          return { data: h.features.includes(filters.feature as string) ? { feature: filters.feature } : null, error: null };
        }
        if (table === "company_foundation" || table === "quarters") return { data: null, error: null };
        if (table === "functions") return { data: h.functions, error: null };
        if (table === "meeting_headlines") return { data: h.headlines, error: null };
        if (table === "profiles") return { data: h.profiles, error: null };
        return { data: [], error: null };
      };
      b.maybeSingle = async () => result();
      b.single = async () => result();
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(res, rej);
      return b;
    },
  };
}
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: async () => fakeDb() }));

const SUMMARY = "## Attendees\n\n- Pat\n\n## Summary\n\nThe team agreed the quote goes out Friday.";
const EXTRACTION = JSON.stringify({ commitments: [], issues: [{ title: "Quote timing" }] });

const kindOf = (req: { system: Array<{ text: string }> }) =>
  req.system[0].text.startsWith("You extract commitments")
    ? "extraction"
    : req.system[0].text.startsWith("You read a leadership team's weekly meeting")
      ? "headlines"
    : req.system[0].text.startsWith("Each item below")
      ? "reword"
    : req.system[0].text.startsWith("You are Aimee, the team's coach in AiMS HQ. You listened to the team's weekly leadership meeting")
      ? "page_summary"
    : req.system[0].text.startsWith("You read the transcript of a team's weekly leadership meeting")
      ? "rubric"
      : "analysis";
const text = (t: string) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: null });

beforeEach(() => {
  vi.clearAllMocks();
  h.writes.length = 0;
  h.features = ["meeting_facilitation_review"];
  h.simplify = [];
  h.functions = [];
  h.headlines = [];
  h.meetingKind = "team";
  h.profiles = [];
  process.env.ANTHROPIC_API_KEY = "test";
});

describe("analyzeMeeting runs its calls at once", () => {
  it("starts the analysis, the extraction, the review, the page summary and the rubric before any of them returns", async () => {
    // Each call waits until all three have started. Run in sequence,
    // the first would wait forever, and the race below says so.
    const started = new Set<string>();
    let release!: () => void;
    const allStarted = new Promise<void>((r) => (release = r));
    const arrive = (k: string) => {
      started.add(k);
      if (started.size === 5) release();
      return allStarted;
    };
    h.create.mockImplementation(async (req) => {
      const k = kindOf(req);
      await arrive(k);
      return text(k === "analysis" ? SUMMARY : k === "extraction" ? EXTRACTION : "{}");
    });
    h.facilitation.mockImplementation(async () => {
      await arrive("facilitation");
      return null;
    });

    const { analyzeMeeting } = await import("./analyze");
    const sequential = new Promise((_, rej) =>
      setTimeout(() => rej(new Error(`only ${[...started].join(", ")} started: the calls ran one after another`)), 2000)
    );
    await Promise.race([analyzeMeeting("m1"), sequential]);

    expect([...started].sort()).toEqual(["analysis", "extraction", "facilitation", "page_summary", "rubric"]);
    expect(h.writes.some((w) => w.table === "meeting_analyses" && w.op === "insert")).toBe(true);
  });
});

describe("one failing call fails the meeting cleanly", () => {
  for (const failing of ["extraction", "analysis"] as const) {
    it(`when the ${failing} fails: the meeting is marked failed and nothing is written`, async () => {
      h.features = ["meeting_facilitation_review", "automated_commitment_tracking"];
      h.create.mockImplementation(async (req) => {
        const k = kindOf(req);
        if (k === failing) throw new Error(`${failing} overloaded`);
        return text(k === "analysis" ? SUMMARY : EXTRACTION);
      });
      h.facilitation.mockResolvedValue(null);

      const { analyzeMeeting } = await import("./analyze");
      await expect(analyzeMeeting("m1")).rejects.toThrow(`${failing} overloaded`);

      const meetingUpdates = h.writes.filter((w) => w.table === "meetings" && w.op === "update");
      expect(meetingUpdates.at(-1)?.payload).toMatchObject({ status: "failed", error: `${failing} overloaded` });
      expect(h.writes.filter((w) => w.table === "meeting_analyses")).toEqual([]);
      expect(h.writes.filter((w) => w.table === "commitments")).toEqual([]);
    });
  }

  it("a failing review is not a failed meeting: it completes with no review", async () => {
    h.create.mockImplementation(async (req) => text(kindOf(req) === "analysis" ? SUMMARY : EXTRACTION));
    h.facilitation.mockRejectedValue(new Error("review overloaded"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    const insert = h.writes.find((w) => w.table === "meeting_analyses" && w.op === "insert");
    expect(insert?.payload).toMatchObject({ facilitation_review_json: null });
    expect(h.writes.filter((w) => w.table === "meetings" && w.op === "update").at(-1)?.payload).toMatchObject({
      status: "complete",
    });
    err.mockRestore();
  });
});

// Nothing about a person's private life in what the company reads
// (voice/personal-detail.ts). On 2026-10-01, 13 of production's 40
// summaries named somebody's health, family or a bereavement.
describe("a summary never stores somebody's private life", () => {
  const PERSONAL =
    "## Attendees\n\n- Pat\n\n## Summary\n\nThe team agreed the quote goes out Friday. Pat was away for a doctor's appointment.";
  const analysisCalls = () =>
    h.create.mock.calls.map(([req]) => req).filter((req) => kindOf(req) === "analysis");
  const stored = () =>
    (h.writes.find((w) => w.table === "meeting_analyses" && w.op === "insert")?.payload ?? {}) as {
      analysis_markdown?: string;
      issues_json?: Array<{ title: string }>;
    };

  const rewordCalls = () =>
    h.create.mock.calls.map(([req]) => req).filter((req) => kindOf(req) === "reword");

  it("rewords only the sentence, never regenerating the summary, and stores the rewrite", async () => {
    h.create.mockImplementation(async (req) =>
      text(
        kindOf(req) === "analysis"
          ? PERSONAL
          : kindOf(req) === "reword"
            ? JSON.stringify(["Pat was away on Tuesday."])
            : EXTRACTION
      )
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(analysisCalls()).toHaveLength(1);
    expect(rewordCalls()[0].messages[0].content).toContain("Pat was away for a doctor's appointment.");
    expect(stored().analysis_markdown).toContain("The team agreed the quote goes out Friday. Pat was away on Tuesday.");
    expect(stored().analysis_markdown).not.toMatch(/doctor/);
    warn.mockRestore();
  });

  it("takes the sentence out when the rewrite still has it, and the meeting completes", async () => {
    h.create.mockImplementation(async (req) =>
      text(
        kindOf(req) === "analysis"
          ? PERSONAL
          : kindOf(req) === "reword"
            ? JSON.stringify(["Pat had a doctor's appointment."])
            : EXTRACTION
      )
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(analysisCalls()).toHaveLength(1);
    expect(stored().analysis_markdown).toContain("The team agreed the quote goes out Friday.");
    expect(stored().analysis_markdown).not.toMatch(/doctor/);
    expect(h.writes.filter((w) => w.table === "meetings" && w.op === "update").at(-1)?.payload).toMatchObject({
      status: "complete",
    });
    // The log says how many, never what.
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/doctor/);
    warn.mockRestore();
  });

  it("does not send a clean summary back", async () => {
    h.create.mockImplementation(async (req) => text(kindOf(req) === "analysis" ? SUMMARY : EXTRACTION));

    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(analysisCalls()).toHaveLength(1);
    expect(stored().analysis_markdown).toBe(SUMMARY);
  });

  const withIssue = (rewrite: string) => async (req: { system: Array<{ text: string }> }) =>
    text(
      kindOf(req) === "analysis"
        ? SUMMARY
        : kindOf(req) === "reword"
          ? JSON.stringify([rewrite])
          : JSON.stringify({ commitments: [], issues: [{ title: "Quote timing" }, { title: "Cover while Pat is on sick leave" }] })
    );

  it("rewords an issue that names it, and never drops it", async () => {
    h.create.mockImplementation(withIssue("Cover Pat's work this week"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(stored().issues_json).toEqual([{ title: "Quote timing" }, { title: "Cover Pat's work this week" }]);
    warn.mockRestore();
  });

  it("keeps an issue it cannot reword, marked for the company admin", async () => {
    h.create.mockImplementation(withIssue("Cover while Pat is on sick leave"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(stored().issues_json).toEqual([
      { title: "Quote timing" },
      { title: "Cover while Pat is on sick leave", needs_rewording: true },
    ]);
    warn.mockRestore();
  });
});

// Each functional area's headline (change 13): filled into the
// meeting's week, never over a person, and never at the meeting's cost.
describe("headlines from the transcript", () => {
  const HEADLINES = JSON.stringify({
    headlines: [
      { function_id: "fn-ops", body: "The Hale job finished early." },
      { function_id: "fn-sales", body: "Two quotes out this week." },
    ],
  });
  const answer = (headlines: string) => async (req: { system: Array<{ text: string }> }) => {
    const k = kindOf(req);
    return text(k === "analysis" ? SUMMARY : k === "headlines" ? headlines : EXTRACTION);
  };

  beforeEach(() => {
    h.simplify = ["transcript-headlines"];
    h.functions = [
      { id: "fn-ops", title: "Operations", lead_id: null },
      { id: "fn-sales", title: "Sales", lead_id: null },
    ];
    h.facilitation.mockResolvedValue(null);
  });

  it("fills the meeting's week, marked with the meeting, and leaves a typed one alone", async () => {
    h.headlines = [{ function_id: "fn-sales", body: "Typed in the room." }];
    h.create.mockImplementation(answer(HEADLINES));
    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    const filled = h.writes.filter((w) => w.table === "meeting_headlines");
    // The meeting was on Tuesday 2026-09-22: its week ends Friday the 25th.
    expect(filled).toEqual([
      {
        table: "meeting_headlines",
        op: "insert",
        payload: {
          company_id: "c1",
          function_id: "fn-ops",
          week_ending: "2026-09-25",
          body: "The Hale job finished early.",
          source_meeting_id: "m1",
        },
      },
    ]);
  });

  it("an unreadable answer is no headlines, and the meeting completes", async () => {
    h.create.mockImplementation(answer("not json"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(h.writes.filter((w) => w.table === "meeting_headlines")).toEqual([]);
    expect(h.writes.filter((w) => w.table === "meetings" && w.op === "update").at(-1)?.payload).toMatchObject({
      status: "complete",
    });
    err.mockRestore();
  });

  it("asks for nothing with the switch off", async () => {
    h.simplify = [];
    h.create.mockImplementation(answer(HEADLINES));
    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");

    expect(h.create.mock.calls.map(([req]) => kindOf(req))).not.toContain("headlines");
    expect(h.writes.filter((w) => w.table === "meeting_headlines")).toEqual([]);
  });
});

// A coaching call (0326) is summarised like a meeting and writes
// nothing anywhere else: no commitments even with automatic tracking
// on, no Headlines boxes, no analytics event. The same
// run as a team meeting is the control: it does each of those, so the
// zeros below are the kind deciding, not an empty fixture.
describe("a coaching call writes nothing outside its own analysis", () => {
  const HEADLINES = JSON.stringify({
    headlines: [{ function_id: "fn-ops", body: "The Hale job finished early." }],
  });
  const COMMITTED = JSON.stringify({
    commitments: [
      {
        description: "Send the Hale quote",
        owner_profile_id: "p-pat",
        due_date: "2026-09-25",
        clarity_success: true,
        clarity_timeline: true,
        clarity_note: null,
      },
    ],
    issues: [{ title: "Quote timing" }],
  });

  beforeEach(() => {
    h.features = ["meeting_facilitation_review", "automated_commitment_tracking"];
    h.simplify = ["transcript-headlines"];
    h.functions = [{ id: "fn-ops", title: "Operations", lead_id: null }];
    h.profiles = [{ id: "p-pat", full_name: "Pat", position: null, status: "active" }];
    h.facilitation.mockResolvedValue(null);
    h.create.mockImplementation(async (req: { system: Array<{ text: string }> }) => {
      const k = kindOf(req);
      return text(k === "analysis" ? SUMMARY : k === "headlines" ? HEADLINES : COMMITTED);
    });
  });

  const run = async (kind: "team" | "coaching") => {
    h.meetingKind = kind;
    const { analyzeMeeting } = await import("./analyze");
    return analyzeMeeting("m1");
  };

  it("control: a team meeting creates commitments, fills a headline, and invites nobody to a debrief", async () => {
    const result = await run("team");
    expect(h.writes.some((w) => w.table === "commitments" && w.op === "insert")).toBe(true);
    expect(h.writes.some((w) => w.table === "meeting_headlines")).toBe(true);
    // The weekly debrief invitation is off (0329; Jason, 2026-11-23).
    expect(h.writes.filter((w) => w.table === "notifications" || w.table === "guide_nudges")).toEqual([]);
    expect(h.weeklyEmail).toHaveBeenCalledTimes(1);
    expect(h.weeklyEmail.mock.calls[0]).toEqual([
      expect.anything(),
      expect.objectContaining({ meetingId: "m1" }),
    ]);
    expect(result.createdCommitmentCount).toBeGreaterThan(0);
  });

  it("a coaching call stores its analysis, extracted items included, and nothing else", async () => {
    // A scored review comes back, as for any meeting; the call keeps
    // its notes and none of its numbers.
    h.facilitation.mockResolvedValue({
      version: 2,
      insufficient_transcript: false,
      overall: 7.4,
      executive_summary: "A good call.",
      strengths: [],
      growth_edges: [],
      experiments: [],
      fourws_audit: [],
      dimensions: {
        rhythm: { score: 3, notes: "" },
        accountability: { score: 8, notes: "" },
        alignment: { score: 7, notes: "" },
        positive_framing: { score: 9, notes: "" },
      },
      agenda_adherence: { score_out_of_5: 1, notes: "" },
    });
    const result = await run("coaching");

    const analysis = h.writes.find((w) => w.table === "meeting_analyses" && w.op === "insert");
    expect(analysis).toBeDefined();
    const row = analysis!.payload as { commitments_json: Array<{ description: string }>; issues_json: Array<{ title: string }> };
    expect(row.commitments_json.map((c) => c.description)).toEqual(["Send the Hale quote"]);
    expect(row.issues_json.map((i) => i.title)).toEqual(["Quote timing"]);

    expect(h.writes.filter((w) => w.table === "commitments")).toEqual([]);
    expect(h.writes.filter((w) => w.table === "issues")).toEqual([]);
    expect(h.writes.filter((w) => w.table === "meeting_headlines")).toEqual([]);
    expect(h.weeklyEmail).not.toHaveBeenCalled();
    expect(h.writes.filter((w) => w.table === "notifications" || w.table === "guide_nudges")).toEqual([]);
    expect(h.create.mock.calls.map(([req]) => kindOf(req))).not.toContain("headlines");
    expect(result.createdCommitmentCount).toBe(0);
    // No facilitation score of any kind: not computed, not stored.
    const stored = analysis!.payload as Record<string, unknown>;
    for (const k of ["score_positive_framing", "score_rhythm", "score_accountability", "score_alignment", "score_agenda", "score_overall", "score_weights"]) {
      expect(stored[k]).toBeNull();
    }
    const review = stored.facilitation_review_json as {
      overall: number | null;
      executive_summary: string;
      dimensions: Record<string, { score: number | null }>;
    };
    expect(review.overall).toBeNull();
    expect(Object.values(review.dimensions).every((d) => d.score === null)).toBe(true);
    expect(review.executive_summary).toBe("A good call.");
    expect(h.writes.filter((w) => w.table === "meetings" && w.op === "update").at(-1)?.payload).toMatchObject({
      status: "complete",
    });
  });
});

describe("the facilitation rubric and the page summary", () => {
  const REVIEW = {
    version: 2,
    insufficient_transcript: false,
    overall: 7,
    executive_summary: "A steady meeting.",
    strengths: [{ title: "Clear owners", evidence: "Pat took the quote." }],
    growth_edges: [],
    experiments: [],
    fourws_audit: [],
    dimensions: {
      rhythm: { score: 7, notes: "" },
      accountability: { score: 7, notes: "" },
      alignment: { score: 7, notes: "" },
      positive_framing: { score: 7, notes: "" },
    },
    agenda_adherence: { score_out_of_5: 4, notes: "" },
  };
  const PAGE = JSON.stringify({
    overview: "The team agreed the quote goes out Friday.",
    sections: [{ part: "commitments", points: ["Pat will send the quote on Friday."] }],
    issues: [],
    decisions: ["The quote goes out Friday."],
    values_shown: [],
    values_to_name: [],
  });
  const stored = () =>
    (h.writes.find((w) => w.table === "meeting_analyses" && w.op === "insert")?.payload ?? {}) as {
      score_overall?: number | null;
      facilitation_review_json?: { overall?: number; rubric?: { value: number; total: number; outOf: number }; page_summary?: { overview: string } } | null;
    };

  beforeEach(() => {
    h.features = ["meeting_facilitation_review"];
    h.facilitation.mockResolvedValue(REVIEW);
    h.create.mockImplementation(async (req: { system: Array<{ text: string }> }) => {
      const k = kindOf(req);
      return text(k === "analysis" ? SUMMARY : k === "extraction" ? EXTRACTION : k === "page_summary" ? PAGE : "{}");
    });
  });

  it("stores the rubric score as the meeting's score, and the page summary beside it", async () => {
    h.meetingKind = "team";
    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");
    const review = stored().facilitation_review_json!;
    expect(review.rubric).toBeTruthy();
    expect(review.overall).toBe(review.rubric!.value);
    expect(stored().score_overall).toBe(review.rubric!.value);
    expect(review.rubric!.value).toBe(Math.round((review.rubric!.total * 100) / review.rubric!.outOf) / 10);
    expect(review.page_summary?.overview).toBe("The team agreed the quote goes out Friday.");
  });

  it("never scores a coaching call or writes its page summary", async () => {
    h.meetingKind = "coaching";
    const { analyzeMeeting } = await import("./analyze");
    await analyzeMeeting("m1");
    const kinds = h.create.mock.calls.map(([req]) => kindOf(req));
    expect(kinds).not.toContain("rubric");
    expect(kinds).not.toContain("page_summary");
    expect(stored().facilitation_review_json?.rubric ?? null).toBeNull();
  });
});
