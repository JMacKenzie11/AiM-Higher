import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";

// WHAT A TURN DOES TODAY, PINNED BEFORE THE ROUTE IS TAKEN APART
// (2026-11-14). The Aimee review found about twenty behaviours of
// POST /api/coach that no test held: the 403 for a read-share, the
// retry that saves no second user row, the context riding on the
// latest user turn only, the cache breakpoint, the tool loop's cap
// and its error payloads, the truncated event, the first plain reply
// held back and retried, the dash strip on save, the title call.
//
// These assert the CURRENT behaviour, including two the review
// flagged as wrong (the retry sends no tools and no cache marker; a
// loop that runs out of passes saves an empty reply). A fix to either
// changes its test here on purpose, in the PR that fixes it.
//
// The composed system prompt and the tool order are pinned by hash
// per conversation shape, so a refactor that moves the composition
// must leave every hash where it was.

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  stream: vi.fn(),
  create: vi.fn(),
  practice: null as unknown,
  convo: null as Row | null,
  access: "owner" as string | null,
  history: [] as Array<{ role: string; content: string }>,
  firstAssistant: null as Row | null,
  lastUser: null as Row | null,
  inserts: [] as Array<{ table: string; payload: unknown }>,
  updates: [] as Array<{ table: string; payload: unknown }>,
  replySaveFails: 0,
  videos: [] as Row[],
}));

vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error {
    status = 500;
  }
  return { default: class { static APIError = APIError; messages = { create: h.create, stream: h.stream }; } };
});
const auth = vi.hoisted(() => ({ getCurrentSession: vi.fn(async () => null) }));
vi.mock("@/lib/auth/current-user", () => ({
  requireProfile: async () => ({ profile: { id: "u1", role: "team_member", company_id: "c1", full_name: "A" } }),
  getCurrentSession: auth.getCurrentSession,
}));
vi.mock("@/lib/instances/current", () => ({ getCurrentInstanceConfig: () => ({}) }));
vi.mock("@/lib/coach/usage", () => ({ logCoachTokenUsage: vi.fn() }));
vi.mock("@/lib/coach/turn-shape", () => ({ logTurnShape: vi.fn() }));
vi.mock("@/lib/observability/report", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/subscriptions/service", async (orig) => ({
  ...(await orig<typeof import("@/lib/subscriptions/service")>()),
  getCompanyFeatures: async () => ["execution", "classroom"],
  companyHasFeature: async () => false,
}));
vi.mock("@/lib/coach/service", async (orig) => ({
  ...(await orig<typeof import("@/lib/coach/service")>()),
  getAccessForConversation: async () => h.access,
}));
vi.mock("@/lib/practices/resolve", () => ({ resolveAgent: async () => h.practice }));
vi.mock("@/lib/aimee/session-offers", async (orig) => ({
  ...(await orig<typeof import("@/lib/aimee/session-offers")>()),
  offerableSessions: async () => [{ id: "prepare-a-hard-conversation", title: "Prepare a hard conversation", offerWhen: "Someone needs to raise a problem." }],
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: async () => {
    throw new Error("the service role was used in a chat turn");
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: async () => ({ data: null, error: null }),
    from(table: string) {
      const b: Record<string, unknown> = {};
      const eqs: Record<string, unknown> = {};
      let inserted: unknown = null;
      for (const m of ["select", "neq", "in", "is", "not", "gt", "gte", "lte", "order", "limit", "delete", "upsert", "or", "ilike"]) b[m] = () => b;
      b.eq = (col: string, val: unknown) => ((eqs[col] = val), b);
      b.insert = (payload: unknown) => (h.inserts.push({ table, payload }), (inserted = payload), b);
      b.update = (payload: unknown) => (h.updates.push({ table, payload }), b);
      const row = () => {
        if (table === "coaching_conversations") return h.convo;
        if (table === "coaching_messages") {
          if (inserted) return { id: `${(inserted as Row).role}-row`, ...(inserted as object) };
          if (eqs.role === "assistant") return h.firstAssistant;
          if (eqs.role === "user") return h.lastUser;
        }
        return null;
      };
      b.maybeSingle = async () => ({ data: row(), error: null });
      b.single = async () => {
        if (table === "coaching_messages" && (inserted as Row | null)?.role === "assistant" && h.replySaveFails > 0) {
          h.replySaveFails -= 1;
          return { data: null, error: { message: "refused" } };
        }
        return { data: row(), error: null };
      };
      // The route reads history newest first and reverses it.
      const list = table === "coaching_messages" ? [...h.history].reverse() : table === "how_to_videos" ? h.videos : [];
      b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: list, error: null }).then(res);
      return b;
    },
  }),
}));

type Final = { content: unknown[]; stop_reason: string; usage: Record<string, number> };
function streamOf(final: Final, deltas: string[] = []) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const text of deltas) yield { type: "content_block_delta", delta: { type: "text_delta", text } };
    },
    finalMessage: async () => final,
  };
}
const usage = { input_tokens: 1, output_tokens: 1 };
const text = (t: string, stop = "end_turn") =>
  streamOf({ content: [{ type: "text", text: t }], stop_reason: stop, usage }, [t]);
const toolUse = (name: string, input: unknown = {}, lead = "") =>
  streamOf(
    { content: [...(lead ? [{ type: "text", text: lead }] : []), { type: "tool_use", id: `tu-${name}`, name, input }], stop_reason: "tool_use", usage },
    lead ? [lead] : []
  );

// A message's text, whether sent as a string or as blocks (the route
// marks some messages for caching, which turns them into blocks).
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((b) => (b as { type?: string; text?: string }).type === "text" ? String((b as { text?: string }).text ?? "") : "").join("")
      : "";

let POST: typeof import("./route").POST;
let TITLE_SYSTEM: string;
beforeAll(async () => {
  ({ POST } = await import("./route"));
  ({ TITLE_SYSTEM } = await import("@/lib/coach/title"));
}, 60_000);

const AGENT = { id: "some-agent", title: "Some agent", promptFile: "prompts/practices/ask-better-questions.md", basePromptMode: "voice_only", skipSetup: false, category: "People", description: "" };
const conversation = (over: Row = {}): Row => ({
  id: "conv1", created_by: "u1", company_id: "c1", practice_id: null, agent_version_id: null,
  debriefing_meeting_id: null, revising_role_id: null, subject_profile_id: null,
  mode: "general", context_kind: "execution", origin: "page", handoff_summary: null, ...over,
});
const LATER = [
  { role: "user", content: "Earlier question." },
  { role: "assistant", content: "Earlier answer." },
  { role: "user", content: "Where do I add a priority?" },
];

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ANTHROPIC_API_KEY = "test";
  h.practice = null;
  h.convo = conversation();
  h.access = "owner";
  h.history = LATER;
  h.firstAssistant = null;
  h.lastUser = null;
  h.inserts = [];
  h.updates = [];
  h.replySaveFails = 0;
  h.videos = [];
  h.stream.mockImplementation(() => text("Fine."));
  h.create.mockResolvedValue({ content: [{ type: "text", text: "A label" }], usage });
});

async function post(body: Row = {}) {
  const req = new Request("http://localhost/api/coach", {
    method: "POST",
    body: JSON.stringify({ conversationId: "conv1", userMessage: "Where do I add a priority?", ...body }),
  });
  const res = await POST(req as never);
  const raw = await res.text();
  const events = raw
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("event: "))
    .map((chunk) => {
      const [e, d] = chunk.split("\n");
      return { event: e.replace(/^event: /, ""), data: JSON.parse(d.replace(/^data: /, "")) as Row };
    });
  // Let fire-and-forget work after the stream (the title) settle.
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  return { status: res.status, raw, events, names: events.map((e) => e.event) };
}
const inserted = (table: string, role?: string) =>
  h.inserts.filter((i) => i.table === table && (!role || (i.payload as Row).role === role)).map((i) => i.payload as Row);
const firstCall = () => h.stream.mock.calls[0][0] as Row;

describe("who may post", () => {
  it("refuses someone the conversation was shared with to read, and a stranger, with 403", async () => {
    h.access = "read";
    expect((await post()).status).toBe(403);
    h.access = null;
    expect((await post()).status).toBe(403);
    expect(h.inserts).toHaveLength(0);
  });

  it("lets the owner and a write-share post", async () => {
    for (const a of ["owner", "write"]) {
      h.access = a;
      expect((await post()).status).toBe(200);
    }
  });

  it("answers 404 for a conversation it cannot read", async () => {
    h.convo = null;
    expect((await post()).status).toBe(404);
  });
});

describe("an ordinary turn", () => {
  it("saves the person's message first, streams the reply, saves it, and bumps the conversation", async () => {
    h.stream.mockImplementation(() => text("Use Plan.", "end_turn"));
    const { names, events } = await post();
    expect(names).toEqual(["ready", "delta", "done"]);
    expect(events[0].data).toEqual({ userMessageId: "user-row" });
    expect(inserted("coaching_messages", "user")).toHaveLength(1);
    expect(inserted("coaching_messages", "assistant")[0].content).toBe("Use Plan.");
    expect(events[2].data.assistantMessageId).toBe("assistant-row");
    expect(h.updates.some((u) => u.table === "coaching_conversations" && "updated_at" in (u.payload as Row))).toBe(true);
  });

  it("tries once more when saving the reply fails, and reports it if that fails too", async () => {
    const { reportError } = await import("@/lib/observability/report");
    h.replySaveFails = 1;
    const once = await post();
    expect(inserted("coaching_messages", "assistant")).toHaveLength(2);
    expect(once.events.at(-1)!.data.assistantMessageId).toBe("assistant-row");
    expect(reportError).not.toHaveBeenCalled();

    h.inserts = [];
    h.replySaveFails = 2;
    const twice = await post();
    expect(twice.events.at(-1)!.data.assistantMessageId).toBeNull();
    expect(reportError).toHaveBeenCalledWith("coach.reply_not_saved", expect.anything(), { conversationId: "conv1" });
  });

  it("strips em dashes from what it saves", async () => {
    h.stream.mockImplementation(() => text("Use Plan — it is there."));
    await post();
    expect(String(inserted("coaching_messages", "assistant")[0].content)).not.toContain("—");
  });

  it("on a retry saves no second copy of the person's message", async () => {
    h.lastUser = { id: "earlier-user-row", role: "user", content: "Where do I add a priority?" };
    const { events } = await post({ retry: true, userMessage: "" });
    expect(inserted("coaching_messages", "user")).toHaveLength(0);
    expect(events[0].data).toEqual({ userMessageId: "earlier-user-row" });
  });

  it("puts a paragraph break between one pass's text and the next", async () => {
    h.stream
      .mockImplementationOnce(() => toolUse("search_help", { query: "priorities" }, "Let me check."))
      .mockImplementation(() => text("It is on Goals & Priorities."));
    const { events } = await post();
    const saved = String(inserted("coaching_messages", "assistant")[0].content);
    expect(saved).toContain("Let me check.\n\nIt is on Goals & Priorities.");
    const shown = events.filter((e) => e.event === "delta").map((e) => (e.data as { text: string }).text).join("");
    expect(shown).toContain("Let me check.\n\nIt is on Goals & Priorities.");
  });

  it("on a retry whose reply was already saved, hands that reply back and asks nothing", async () => {
    h.lastUser = { id: "earlier-user-row", role: "user", content: "Where do I add a priority?", created_at: "2026-12-07T10:00:00Z" };
    h.firstAssistant = { id: "saved-reply", role: "assistant", content: "It is on Goals & Priorities." };
    const { events } = await post({ retry: true, userMessage: "" });
    expect(h.stream).not.toHaveBeenCalled();
    expect(events.find((e) => e.event === "delta")?.data).toEqual({ text: "It is on Goals & Priorities." });
    expect(events.find((e) => e.event === "done")?.data).toMatchObject({ assistantMessageId: "saved-reply" });
  });

  it("never sends a conversation that ends on Aimee's own reply", async () => {
    h.history = [
      { role: "user", content: "Where do I add a priority?" },
      { role: "assistant", content: "On Goals & Priorities." },
    ];
    h.lastUser = { id: "earlier-user-row", role: "user", content: "Where do I add a priority?", created_at: "2026-12-07T10:00:00Z" };
    await post({ retry: true, userMessage: "" });
    const messages = firstCall().messages as Array<{ role: string }>;
    expect(messages[messages.length - 1].role).toBe("user");
  });

  it("puts the context on the latest user turn only", async () => {
    await post();
    const messages = firstCall().messages as Array<{ role: string; content: unknown }>;
    expect(messages[0]).toEqual({ role: "user", content: "Earlier question." });
    expect(textOf(messages[1].content)).toBe("Earlier answer.");
    expect(textOf(messages[2].content)).toContain("<coaching_context>");
    expect(textOf(messages[2].content).endsWith("Where do I add a priority?")).toBe(true);
  });

  it("marks the conversation for caching: its end, and the reply before the latest message", async () => {
    await post();
    const messages = firstCall().messages as Array<{ role: string; content: unknown }>;
    const marked = (m: { content: unknown }) =>
      Array.isArray(m.content) && (m.content as Array<Row>).at(-1)?.cache_control !== undefined;
    expect(messages.map(marked)).toEqual([false, true, true]);
    // The four marks the API allows, at most: two on the system prompt.
    const system = firstCall().system as Array<Row>;
    expect(system.filter((b) => b.cache_control).length + messages.filter(marked).length).toBeLessThanOrEqual(4);
    // What is saved is never marked.
    expect(typeof inserted("coaching_messages", "user")[0].content).toBe("string");
  });

  it("caches the shared instructions apart from what varies by person (phase 1c)", async () => {
    await post();
    const system = firstCall().system as Array<Row>;
    expect(system).toHaveLength(2);
    expect(system.every((b) => (b.cache_control as Row)?.type === "ephemeral")).toBe(true);
    // The first block is the base alone: nothing per person or page in it.
    expect(String(system[0].text)).not.toMatch(/<app_pages>|<panel>|<guided_sessions>/);
    expect(String(system[1].text)).toMatch(/<app_pages>/);
  });

  it("says when a reply was cut off at the ceiling", async () => {
    h.stream.mockImplementation(() => text("Half a", "max_tokens"));
    const { names } = await post();
    expect(names).toContain("truncated");
  });

  it("sends an error event when the model call fails, and still bumps the conversation", async () => {
    h.stream.mockImplementation(() => {
      throw new Error("boom");
    });
    const { events } = await post();
    expect(events.map((e) => e.event)).toEqual(["ready", "error"]);
    // The person reads a sentence, never the raw error (2026-12-07).
    expect(events[1].data.message).toBe("Something went wrong on our side. Try again.");
    expect(h.updates.some((u) => u.table === "coaching_conversations")).toBe(true);
  });
});

describe("setup", () => {
  // React's cache() does not memoise in a route handler, so every
  // helper that looked the session up again signed the person in
  // again: three or four times a panel turn (2026-11-14).
  it("never signs the person in again after the route has", async () => {
    h.convo = conversation({ origin: "panel" });
    await post({ pageContext: { path: "/plan", record: null } });
    expect(auth.getCurrentSession).not.toHaveBeenCalled();
  });

  it("reports how long setup took, the wait for first text, and whether the reply was sent back", async () => {
    const { logTurnShape } = await import("@/lib/coach/turn-shape");
    await post();
    expect(logTurnShape).toHaveBeenCalledTimes(1);
    const shape = vi.mocked(logTurnShape).mock.calls[0][0] as Row;
    expect(shape.pre_stream_ms).toEqual(expect.any(Number));
    expect(shape.first_text_ms).toEqual(expect.any(Number));
    expect(shape.total_ms).toEqual(expect.any(Number));
    expect(shape.retried).toBe(false);
  });
});

describe("the tool loop", () => {
  it("runs a tool, gives the model its result, and joins the text of both passes", async () => {
    h.stream
      .mockImplementationOnce(() => toolUse("about_aims", {}, "Let me check. "))
      .mockImplementation(() => text("It is on Plan."));
    const { names } = await post();
    expect(names).toEqual(["ready", "delta", "tool", "delta", "done"]);
    const second = h.stream.mock.calls[1][0].messages as Array<{ role: string; content: unknown }>;
    const results = second[second.length - 1].content as Array<Row>;
    expect(results[0].type).toBe("tool_result");
    expect(inserted("coaching_messages", "assistant")[0].content).toBe("Let me check. It is on Plan.");
  });

  it("sends how to write quick replies and records with the first lookup's results, once a turn", async () => {
    const { DISPLAY_BLOCKS_NOTE } = await import("@/lib/aimee/display-blocks");
    h.stream
      .mockImplementationOnce(() => toolUse("about_aims", {}))
      .mockImplementationOnce(() => toolUse("about_aims", {}))
      .mockImplementation(() => text("Here."));
    await post();
    const system = JSON.stringify(h.stream.mock.calls[0][0].system);
    expect(system).not.toContain("quick_replies");
    const third = h.stream.mock.calls[2][0].messages as Array<{ role: string; content: unknown }>;
    const notes = third.flatMap((m) =>
      Array.isArray(m.content) ? (m.content as Row[]).filter((b) => b.type === "text" && b.text === DISPLAY_BLOCKS_NOTE) : []
    );
    expect(notes).toHaveLength(1);
  });

  it("puts a how-to video the help search matched above the reply, sent before her text", async () => {
    h.videos = [{ task_key: "commitments.add", title: "Add a commitment", roles: [], match_phrases: ["add a commitment"] }];
    h.stream
      .mockImplementationOnce(() => toolUse("search_help", { query: "how do I add a commitment" }))
      .mockImplementation(() => text("Press Add a commitment."));
    const { events } = await post();
    const deltas = events.filter((e) => e.event === "delta").map((e) => (e.data as { text: string }).text);
    expect(deltas[0]).toBe("```how_to_video\ncommitments.add\n```\n\n");
    expect(String(inserted("coaching_messages", "assistant")[0].content)).toBe(
      "```how_to_video\ncommitments.add\n```\n\nPress Add a commitment."
    );
    // She is told it is there, and not to mention it.
    const second = h.stream.mock.calls[1][0].messages as Array<{ role: string; content: unknown }>;
    const result = JSON.parse(String((second[second.length - 1].content as Row[])[0].content));
    expect(result.video_above_reply).toBe("Add a commitment");
  });

  it("says nothing about video when the help search matched none", async () => {
    h.videos = [{ task_key: "commitments.add", title: "Add a commitment", roles: [], match_phrases: ["add a commitment"] }];
    h.stream
      .mockImplementationOnce(() => toolUse("search_help", { query: "priorities" }))
      .mockImplementation(() => text("It is on Goals & Priorities."));
    await post();
    const saved = String(inserted("coaching_messages", "assistant")[0].content);
    expect(saved).not.toContain("how_to_video");
    const second = h.stream.mock.calls[1][0].messages as Array<{ role: string; content: unknown }>;
    expect(String((second[second.length - 1].content as Row[])[0].content)).not.toContain("video");
  });

  it("never shows her a video block from an earlier reply", async () => {
    h.history = [
      { role: "user", content: "How do I add a commitment?" },
      { role: "assistant", content: "```how_to_video\ncommitments.add\n```\n\nPress Add a commitment." },
      { role: "user", content: "Thanks. And a priority?" },
    ];
    await post();
    expect(JSON.stringify(firstCall().messages)).not.toContain("how_to_video");
  });

  it("answers an unknown tool with an error payload, never a crash", async () => {
    h.stream
      .mockImplementationOnce(() => toolUse("no_such_tool"))
      .mockImplementation(() => text("Done."));
    await post();
    const second = h.stream.mock.calls[1][0].messages as Array<{ role: string; content: unknown }>;
    const results = second[second.length - 1].content as Array<Row>;
    expect(JSON.parse(String(results[0].content))).toEqual({ status: "error", message: "unknown tool: no_such_tool" });
  });

  it("stops after four passes, and the last pass may not call a tool, so it answers", async () => {
    h.stream
      .mockImplementationOnce(() => toolUse("no_such_tool"))
      .mockImplementationOnce(() => toolUse("no_such_tool"))
      .mockImplementationOnce(() => toolUse("no_such_tool"))
      .mockImplementation(() => text("Here is what I found."));
    await post();
    expect(h.stream).toHaveBeenCalledTimes(4);
    const calls = h.stream.mock.calls.map((c) => c[0] as Row);
    expect(calls.slice(0, 3).every((c) => c.tool_choice === undefined)).toBe(true);
    expect(calls[3].tool_choice).toEqual({ type: "none" });
    expect(calls[3].tools).toBeDefined();
    expect(inserted("coaching_messages", "assistant")[0].content).toBe("Here is what I found.");
  });
});

describe("the first reply in plain Aimee", () => {
  beforeEach(() => {
    h.history = [{ role: "user", content: "Where do I add a priority?" }];
  });

  // Streamed since 2026-12-07 (plan decision 4, phase 1c): holding it
  // back roughly doubled the wait for it. Its rule breaks are counted.
  it("streams as it is written, and is not sent back", async () => {
    h.stream.mockImplementation(() => streamOf({ content: [{ type: "text", text: "What are you planning? Who is it for?" }], stop_reason: "end_turn", usage }, ["What are you planning?", " Who is it for?"]));
    const { names } = await post();
    expect(names.filter((n) => n === "delta").length).toBeGreaterThan(1);
    expect(h.create.mock.calls.filter((c) => (c[0] as Row).system !== TITLE_SYSTEM)).toHaveLength(0);
    expect(inserted("coaching_messages", "assistant")[0].content).toBe("What are you planning? Who is it for?");
  });

  it("is still counted when it breaks a rule, as a first reply", async () => {
    h.stream.mockImplementation(() => text("What are you planning? Who is it for?"));
    await post();
    const breaks = h.inserts.filter((i) => i.table === "voice_rule_breaks");
    expect(breaks).toHaveLength(1);
    expect((breaks[0].payload as Row).surface).toBe("first_reply");
  });

  it("a held-back turn (a debrief reply) is sent back once when it breaks a rule, and the better answer is kept", async () => {
    h.convo = conversation({ debriefing_meeting_id: "m1" });
    h.stream.mockImplementation(() => text("Let's sit with that for a moment."));
    h.create.mockImplementation(async (args: Row) =>
      args.system === TITLE_SYSTEM
        ? { content: [{ type: "text", text: "A label" }], usage }
        : { content: [{ type: "text", text: "What did you notice first?" }], usage }
    );
    const { events } = await post();
    const retry = h.create.mock.calls.map((c) => c[0] as Row).find((a) => a.system !== TITLE_SYSTEM)!;
    expect(retry).toBeDefined();
    // The retry reuses the cache: the same tools with calls switched
    // off, and the cached system prompt (2026-11-14; before, neither).
    expect(retry.tool_choice).toEqual({ type: "none" });
    expect((retry.system as Array<Row>)[0].cache_control).toEqual({ type: "ephemeral" });
    expect(events.find((e) => e.event === "delta")!.data.text).toBe("What did you notice first?");
    expect(inserted("coaching_messages", "assistant")[0].content).toBe("What did you notice first?");
  });

  it("leaves a name the person gave it while the reply was arriving", async () => {
    h.convo = conversation({ title: "Budget talk" });
    await post();
    expect(h.updates.some((u) => "title" in (u.payload as Row))).toBe(false);
  });

  it("names the conversation after the first exchange, from the bare exchange", async () => {
    h.convo = conversation({ title: "Coaching · Nov 14" });
    await post();
    const title = h.create.mock.calls.map((c) => c[0] as Row).find((a) => a.system === TITLE_SYSTEM);
    expect(title).toBeDefined();
    const msgs = title!.messages as Array<{ role: string; content: string }>;
    expect(msgs[0]).toEqual({ role: "user", content: "Where do I add a priority?" });
    expect(h.updates.some((u) => (u.payload as Row).title === "A label")).toBe(true);
  });
});

describe("an opener", () => {
  it("sends back the saved opener rather than writing a second", async () => {
    h.firstAssistant = { id: "opener-row", role: "assistant", content: "Hello again." };
    const { names, events } = await post({ generateOpener: true, userMessage: "" });
    expect(names).toEqual(["delta", "done"]);
    expect(events[0].data.text).toBe("Hello again.");
    expect(h.stream).not.toHaveBeenCalled();
  });
});

// The system prompt and tool list each shape is sent, by hash. A
// refactor that moves composition around must leave these unchanged;
// a deliberate prompt change updates the snapshot in its own PR.
describe("what each kind of conversation is sent", () => {
  const shapes: Record<string, () => void> = {
    "plain Aimee on the page": () => {},
    "plain Aimee in the panel": () => (h.convo = conversation({ origin: "panel" })),
    "about a person": () => (h.convo = conversation({ mode: "about", subject_profile_id: "s1" })),
    "an agent": () => {
      h.practice = AGENT;
      h.convo = conversation({ practice_id: "some-agent" });
    },
  };
  for (const [name, setup] of Object.entries(shapes)) {
    it(name, async () => {
      setup();
      await post();
      const call = firstCall();
      const system = (call.system as Array<{ text: string }>).map((b) => b.text).join("\n");
      const tools = (call.tools as Array<{ name: string }>).map((t) => t.name);
      // Nothing in the system prompt may change by the day, or the
      // cache misses and this hash rots overnight.
      expect(system).not.toMatch(/\b20\d\d-\d\d-\d\d\b|\b(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}\b/);
      expect({
        system: createHash("sha256").update(system).digest("hex").slice(0, 16),
        systemChars: system.length,
        tools,
      }).toMatchSnapshot();
    });
  }
});
