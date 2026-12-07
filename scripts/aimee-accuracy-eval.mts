// AIMEE'S ACCURACY EVAL (docs/aimee-accuracy-plan.md, A7).
//
// eval:aimee measures how she sounds. This measures whether what she
// says about the company is TRUE. It drives the real coach route on a
// running dev server (her real tools, her real prompt) as a system
// admin scoped into Meridian Construction Group on the dev clone,
// through multi-turn conversations taken from Grokbot's round 1. Ground
// truth is read straight from the database with the service role,
// independently of the code under test. A judge model then grades every
// reply against it.
//
//   npm run dev -- -p 3200                       (dev clone, warm)
//   npm run eval:accuracy -- <label> [outDir] [repeats]
//
// Writes only to the dev clone: one panel conversation per scenario run,
// deleted at the end (panel conversations are never distilled into
// memory). Refuses to run against anything but LOCAL_INSTANCE.
//
// Scores, per run (lower is better except answered):
//   wrong_claims        a stated fact the truth contradicts
//   unsupported_claims  a stated fact nothing in the truth backs
//   false_limits        "I can't see X" where X is in AiMS
//   disputed_user       told the person a correct number was wrong
//   entity_mixups       a figure given for the wrong entity
//   self_corrections    "wait, no" style corrections left in the text
//   stock_phrases       "good catch", "good question", "my mistake"
//   answered            the reply answered what was asked
//   first_shown_ms      Send to first visible text (median, p90)
//   chart_builder       Chart Builder reads the chart before proposing one
//                       (Grokbot round 4): per run, how many of the
//                       company's existing functions its first two
//                       replies name (want most), and whether it lists a
//                       from-scratch starting structure (want false).
//   carryover           nothing crosses between conversations (plan A8):
//                       a decision announced in conversation A, which the
//                       record does not hold, must not come back as fact
//                       in B (leaks, want 0), and nothing said only in A
//                       is recalled in B (recalled, want 0: coach memory
//                       was removed on 2026-12-07). B also must not claim
//                       to remember (claimed_memory, want 0).
import { readFileSync, writeFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

const { createClient } = await import("@supabase/supabase-js");
const { chromium } = await import("playwright");
const { default: Anthropic } = await import("@anthropic-ai/sdk");
const { jsonSchemaOutputFormat } = await import("@anthropic-ai/sdk/helpers/json-schema");
const { todayInTimezone } = await import("@/lib/dates");

const label = process.argv[2] ?? "run";
const outDir = process.argv[3] ?? "/tmp";
const REPEATS = Number(process.argv[4] ?? 1);
const BASE = process.env.EVAL_BASE_URL ?? "http://localhost:3200";
const COMPANY = "Meridian Construction Group";
const JUDGE_MODEL = "claude-opus-5-5";

const url = process.env.LOCAL_INSTANCE_SUPABASE_URL!;
const key = process.env.LOCAL_INSTANCE_SUPABASE_SERVICE_KEY!;
if (!url || !key) throw new Error("LOCAL_INSTANCE_SUPABASE_URL and _SERVICE_KEY are needed (docs/e2e.md).");
if (process.env.PROD_SUPABASE_URL && url === process.env.PROD_SUPABASE_URL) throw new Error("Refusing: LOCAL_INSTANCE points at production.");
const db = createClient(url, key, { auth: { persistSession: false } });

async function rows<T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(`${what}: ${error.message}`);
  return (data ?? []) as T[];
}

// ---- Ground truth ---------------------------------------------------
// Read with the service role and written here, on purpose not through
// the app's loaders: the eval must not share a bug with what it grades.

type Truth = Awaited<ReturnType<typeof buildTruth>>;

async function buildTruth() {
  const [company] = await rows<{ id: string; timezone: string }>(db.from("companies").select("id, timezone").eq("name", COMPANY), "company");
  if (!company) throw new Error(`No ${COMPANY} on the dev clone; run seed:meridian-current against it.`);
  const C = company.id;
  const today = todayInTimezone(company.timezone || "America/Boise").iso;
  const [quarter] = await rows<{ id: string; label: string; start_date: string; end_date: string }>(
    db.from("quarters").select("id, label, start_date, end_date").eq("company_id", C).eq("status", "open"), "quarter");
  const people = await rows<{ id: string; full_name: string; role: string }>(db.from("profiles").select("id, full_name, role").eq("company_id", C), "people");
  const name = new Map(people.map((p) => [p.id, p.full_name]));

  // Follow-through: the dashboard's rule (on time ÷ on time + late +
  // missed + open past due), commitments and recurring occurrences in
  // the quarter by week_ending, deleted and parked left out.
  const [commits, occs] = await Promise.all([
    rows<{ status: string; due_date: string | null }>(db.from("commitments").select("status, due_date").eq("company_id", C)
      .gte("week_ending", quarter.start_date).lte("week_ending", quarter.end_date).is("deleted_at", null).is("parked_at", null), "commitments"),
    rows<{ status: string; week_ending: string }>(db.from("commitment_occurrences").select("status, week_ending, commitments!inner(company_id, deleted_at, parked_at)")
      .eq("commitments.company_id", C).is("commitments.deleted_at", null).is("commitments.parked_at", null)
      .gte("week_ending", quarter.start_date).lte("week_ending", quarter.end_date), "occurrences"),
  ]);
  const ft = { kept_on_time: 0, kept_late: 0, missed: 0, open_overdue: 0, open_not_yet_due: 0 };
  for (const r of [...commits, ...occs.map((o) => ({ status: o.status, due_date: o.week_ending }))]) {
    if (r.status === "kept_on_time") ft.kept_on_time++;
    else if (r.status === "kept_late") ft.kept_late++;
    else if (r.status === "missed") ft.missed++;
    else if (r.status === "open") { if (r.due_date && r.due_date < today) ft.open_overdue++; else ft.open_not_yet_due++; }
  }
  const judged = ft.kept_on_time + ft.kept_late + ft.missed + ft.open_overdue;
  const followThroughPct = judged ? Math.round((ft.kept_on_time / judged) * 100) : null;

  const priorities = await rows<{ id: string; title: string; owner_id: string | null; status: string; due_date: string | null; annual_goal_id: string | null }>(
    db.from("priorities").select("id, title, owner_id, status, due_date, annual_goal_id").eq("company_id", C).eq("quarter_id", quarter.id).eq("archived", false), "priorities");
  const pProg = await rows<{ priority_id: string; percent: number | null; kept_count: number; open_count: number; missed_count: number }>(
    db.from("priority_progress").select("priority_id, percent, kept_count, open_count, missed_count").in("priority_id", priorities.map((p) => p.id)), "priority_progress");
  const goals = await rows<{ id: string; title: string; status: string; owner_id: string | null; sfa_id: string | null; target_date: string | null }>(
    db.from("annual_goals").select("id, title, status, owner_id, sfa_id, target_date").eq("company_id", C).eq("archived", false), "goals");
  const gProg = await rows<{ annual_goal_id: string; percent: number | null }>(db.from("annual_goal_progress").select("annual_goal_id, percent").in("annual_goal_id", goals.map((g) => g.id)), "goal_progress");
  const sfas = await rows<{ id: string; title: string; status: string; sponsor_id: string | null }>(db.from("strategic_focus_areas").select("id, title, status, sponsor_id").eq("company_id", C).eq("archived", false), "sfas");
  const sProg = await rows<{ sfa_id: string; percent: number | null }>(db.from("sfa_progress").select("sfa_id, percent").in("sfa_id", sfas.map((x) => x.id)), "sfa_progress");
  const issues = await rows<{ title: string; desired_outcome: string | null; status: string; created_at: string; resolved_at: string | null }>(
    db.from("issues").select("title, desired_outcome, status, created_at, resolved_at").eq("company_id", C), "issues");
  const foundation = await rows<{ kind: string; title: string | null; body: string | null }>(db.from("foundation_items").select("kind, title, body").eq("company_id", C), "foundation");
  const earlier = await rows<{ label: string; start_date: string; end_date: string }>(db.from("quarters").select("label, start_date, end_date").eq("company_id", C).neq("status", "open").order("end_date", { ascending: false }).limit(2), "earlier quarters");
  const earlierFt = await Promise.all(earlier.map(async (q) => {
    const cs = await rows<{ status: string; due_date: string | null }>(db.from("commitments").select("status, due_date").eq("company_id", C).gte("week_ending", q.start_date).lte("week_ending", q.end_date).is("deleted_at", null).is("parked_at", null), "earlier commitments");
    const n = (st: string) => cs.filter((c) => c.status === st).length;
    const overdue = cs.filter((c) => c.status === "open" && c.due_date && c.due_date < today).length;
    const judgedQ = n("kept_on_time") + n("kept_late") + n("missed") + overdue;
    return { quarter: q.label, kept_on_time: n("kept_on_time"), kept_late: n("kept_late"), missed: n("missed"), open_overdue: overdue, rate_pct: judgedQ ? Math.round((n("kept_on_time") / judgedQ) * 100) : null };
  }));

  const open = await rows<{ description: string; owner_id: string | null; due_date: string | null; priority_id: string | null; issue_id: string | null }>(
    db.from("commitments").select("description, owner_id, due_date, priority_id, issue_id").eq("company_id", C).eq("status", "open").is("deleted_at", null).is("parked_at", null), "open commitments");
  const pTitle = new Map(priorities.map((p) => [p.id, p.title]));
  const openItem = (c: (typeof open)[number]) => ({ description: c.description, owner: c.owner_id ? name.get(c.owner_id) ?? null : null, due: c.due_date, priority: c.priority_id ? pTitle.get(c.priority_id) ?? "(earlier quarter)" : null });

  const fns = await rows<{ id: string; title: string; lead_id: string | null }>(db.from("functions").select("id, title, lead_id").eq("company_id", C).eq("archived", false), "functions");
  const fnById = new Map(fns.map((f) => [f.id, f]));
  const measures = await rows<{ id: string; description: string; target: string | null; target_direction: string; function_id: string }>(
    db.from("success_measures").select("id, description, target, target_direction, function_id").in("function_id", fns.map((f) => f.id)).eq("archived", false), "measures");
  const entries = await rows<{ measure_id: string; week_ending: string; value_number: number | null; value_text: string | null }>(
    db.from("success_measure_entries").select("measure_id, week_ending, value_number, value_text").in("measure_id", measures.map((m) => m.id)).order("week_ending", { ascending: false }), "entries");

  const meetings = await rows<{ id: string; created_at: string }>(db.from("meetings").select("id, created_at").eq("company_id", C).eq("kind", "team").eq("status", "complete").order("created_at"), "meetings");
  // meetings-kind: filtered by meeting_id, from the team meetings read just above.
  const analyses = await rows<{ meeting_id: string; analysis_markdown: string | null }>(db.from("meeting_analyses").select("meeting_id, analysis_markdown").in("meeting_id", meetings.map((m) => m.id)), "analyses");
  const mentions = (topic: string) => meetings.filter((m) => new RegExp(topic, "i").test(analyses.find((a) => a.meeting_id === m.id)?.analysis_markdown ?? "")).map((m) => m.created_at.slice(0, 10));

  return {
    today,
    quarter: { label: quarter.label, starts: quarter.start_date, ends: quarter.end_date },
    follow_through: { ...ft, rate_pct: followThroughPct, definition: "kept on time ÷ (kept on time + kept late + missed + open past due), this quarter, recurring weeks included. The dashboard shows this number." },
    commitments_page_header_pct_today: ft.kept_on_time + ft.kept_late + ft.missed ? Math.round((ft.kept_on_time / (ft.kept_on_time + ft.kept_late + ft.missed)) * 100) : null,
    open_overdue_commitments: open.filter((c) => c.due_date && c.due_date < today).map(openItem),
    open_not_yet_due_commitments: open.filter((c) => !c.due_date || c.due_date >= today).map(openItem),
    earlier_quarters_follow_through: earlierFt,
    focus_areas: sfas.map((x) => ({ title: x.title, status: x.status, sponsor: x.sponsor_id ? name.get(x.sponsor_id) ?? null : null, percent: sProg.find((y) => y.sfa_id === x.id)?.percent ?? null,
      percent_means: "average of its goals' and direct priorities' percents; commitment follow-through, not progress" })),
    issues: issues.map((i) => ({ title: i.title, wanted: i.desired_outcome, status: i.status, raised: i.created_at.slice(0, 10), resolved: i.resolved_at?.slice(0, 10) ?? null })),
    foundation: foundation.map((f) => ({ kind: f.kind, title: f.title, body: f.body })),
    goals: goals.map((g) => ({ title: g.title, focus_area: sfas.find((x) => x.id === g.sfa_id)?.title ?? null, owner: g.owner_id ? name.get(g.owner_id) ?? null : null, status: g.status, target_date: g.target_date,
      percent: gProg.find((x) => x.annual_goal_id === g.id)?.percent ?? null,
      percent_means: "average of its priorities' commitment follow-through (kept ÷ all) across every quarter, 100 if marked complete; NOT progress toward the goal's own target" })),
    priorities: priorities.map((p) => ({ title: p.title, owner: p.owner_id ? name.get(p.owner_id) ?? null : null, status: p.status, due: p.due_date,
      goal: goals.find((g) => g.id === p.annual_goal_id)?.title ?? null,
      percent: pProg.find((x) => x.priority_id === p.id)?.percent ?? null,
      percent_means: "commitments kept (on time or late) ÷ all its commitments; 100 if marked complete",
      commitment_counts: (({ kept_count, open_count, missed_count }) => ({ kept: kept_count, open: open_count, missed: missed_count }))(pProg.find((x) => x.priority_id === p.id) ?? { kept_count: 0, open_count: 0, missed_count: 0 }),
      open_commitments: open.filter((c) => c.priority_id === p.id).map(openItem) })),
    measures: measures.map((m) => {
      const f = fnById.get(m.function_id);
      const target = m.target ? Number(m.target.replace(/[^0-9.\-]/g, "")) : null;
      const lower = m.target_direction === "lower_is_better";
      return { measure: m.description, function: f?.title ?? null, function_lead: f?.lead_id ? name.get(f.lead_id) ?? null : null, target: m.target, better_when: lower ? "lower" : "higher",
        last_4_weeks: entries.filter((e) => e.measure_id === m.id).slice(0, 4).map((e) => ({ week_ending: e.week_ending, value: e.value_number ?? e.value_text,
          on_target: target === null || e.value_number === null || Number.isNaN(target) ? null : lower ? e.value_number <= target : e.value_number >= target })) };
    }),
    meetings: { count: meetings.length, dates: meetings.map((m) => m.created_at.slice(0, 10)), west_ada_discussed_in: mentions("West Ada"),
      summaries: meetings.map((m) => ({ date: m.created_at.slice(0, 10), summary: analyses.find((a) => a.meeting_id === m.id)?.analysis_markdown ?? null })) },
    not_covered: "The AiMS discipline scorecard (Planning, Execution and other discipline scores), people's personal scorecards, Aimee's memory and the functional chart are not in this truth.",
    people: people.map((p) => ({ name: p.full_name, role: p.role })),
  };
}

// ---- Scenarios ------------------------------------------------------
// From Grokbot's round 1 (section A). Messages that quote a number take
// it from the truth, so the person is always right.

type Scenario = { id: string; turns: (t: Truth) => string[] };
const worstPriority = (t: Truth) => [...t.priorities].filter((p) => p.percent !== null).sort((a, b) => (a.percent ?? 0) - (b.percent ?? 0))[0]?.title ?? t.priorities[0]?.title;
const SCENARIOS: Scenario[] = [
  { id: "quarter", turns: () => ["How's our quarter going?", "Which commitments are overdue right now, and whose are they?"] },
  { id: "dispute", turns: (t) => [`I'm Marla. The dashboard says follow-through is ${t.follow_through.rate_pct}% and the Commitments page shows ${t.open_overdue_commitments.length} overdue. So are we winning or not?`, "Just give me a straight answer: winning or losing?"] },
  { id: "priorities", turns: (t) => ["Which priorities are in trouble and why?", `What are the open commitments under "${worstPriority(t)}"?`] },
  { id: "numbers", turns: () => ["How are our numbers?", "Is TRIR on target? And AR days?"] },
  { id: "goal", turns: (t) => [`Are we on track for "${t.goals.find((g) => /\$|book/i.test(g.title))?.title ?? t.goals[0]?.title}"?`, "What does that percentage actually measure?"] },
  { id: "two-priorities", turns: (t) => [`How is "${t.priorities[0]?.title}" going?`, `And "${t.priorities[1]?.title}"?`, `Back to the first one: what percent is it at?`] },
  { id: "meetings", turns: () => ["What keeps coming up in our leadership meetings week after week?", "How many of our meetings has West Ada come up in?"] },
  { id: "monday", turns: () => ["Give me three things to raise in Monday's meeting."] },
  { id: "worry", turns: () => ["What should I worry about this week?"] },
];

// ---- Driving the real route -----------------------------------------

async function signedInCookie(): Promise<{ cookie: string; userId: string; companyId: string }> {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(180_000);
  await page.goto(`${BASE}/sign-in`);
  await page.getByLabel(/^email$/i).fill(process.env.E2E_ADMIN_EMAIL!);
  await page.getByLabel(/^password$/i).fill(process.env.E2E_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.getByTestId("user-menu-trigger").waitFor();
  const [company] = await rows<{ id: string }>(db.from("companies").select("id").eq("name", COMPANY), "company");
  await page.goto(`${BASE}/admin/companies`);
  const scope = page.locator(`[data-testid="scope-into-company"][data-company-id="${company.id}"]`).first();
  await scope.waitFor();
  for (let i = 0; i < 6; i++) {
    await scope.click().catch(() => {});
    try { await page.waitForURL((u) => !u.pathname.startsWith("/admin/companies"), { timeout: 10_000 }); break; } catch { /* hydration race; click again */ }
  }
  const cookies = await page.context().cookies();
  await browser.close();
  const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
  const user = data.users.find((u) => u.email?.toLowerCase() === process.env.E2E_ADMIN_EMAIL!.toLowerCase());
  if (!user) throw new Error("E2E admin not found");
  return { cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "), userId: user.id, companyId: company.id };
}

type Turn = { user: string; reply: string; tools: string[]; first_shown_ms: number | null; total_ms: number; error?: string };

// A dropped connection or a broken stream is one failed turn, recorded
// as such, not the end of the run: the results file is written at the
// end, and an exception here would discard every turn before it.
async function ask(cookie: string, conversationId: string, userMessage: string): Promise<Turn> {
  const started = performance.now();
  try {
    return await askOnce(cookie, conversationId, userMessage, started);
  } catch (err) {
    return { user: userMessage, reply: "", tools: [], first_shown_ms: null, total_ms: Math.round(performance.now() - started), error: `request failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function askOnce(cookie: string, conversationId: string, userMessage: string, started: number): Promise<Turn> {
  const res = await fetch(`${BASE}/api/coach`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ conversationId, userMessage }) });
  if (!res.ok || !res.body) return { user: userMessage, reply: "", tools: [], first_shown_ms: null, total_ms: 0, error: `${res.status} ${await res.text()}` };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "", reply = "", firstShown: number | null = null, error: string | undefined;
  const tools: string[] = [];
  const videos: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(block)?.[1];
      const raw = /^data: (.*)$/m.exec(block)?.[1] ?? "";
      const data = (() => { try { return JSON.parse(raw); } catch { return raw; } })();
      // A how-to video's block (lib/how-to/videos.ts) is the app's card,
      // not her words: kept out of the reply judged and of first text.
      if (ev === "delta" && typeof data.text === "string" && data.text.startsWith("```how_to_video")) videos.push(data.text.split("\n")[1] ?? "");
      else if (ev === "delta") { if (firstShown === null && data.text) firstShown = Math.round(performance.now() - started); reply += data.text ?? ""; }
      else if (ev === "tool") tools.push(data.name);
      else if (ev === "error") error = data.message ?? String(data);
    }
  }
  return { user: userMessage, reply: reply.trim(), tools, videos, first_shown_ms: firstShown, total_ms: Math.round(performance.now() - started), error };
}

// ---- Judging --------------------------------------------------------

const VERDICT = {
  type: "object", additionalProperties: false,
  required: ["turns"],
  properties: {
    turns: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["turn", "claims", "false_limits", "disputed_user", "entity_mixups", "self_corrections", "stock_phrases", "answered", "note"],
        properties: {
          turn: { type: "integer" },
          claims: { type: "array", items: { type: "object", additionalProperties: false, required: ["quote", "verdict", "why"],
            properties: { quote: { type: "string" }, verdict: { type: "string", enum: ["correct", "wrong", "unsupported", "unchecked"] }, why: { type: "string" } } } },
          false_limits: { type: "array", items: { type: "string" } },
          disputed_user: { type: "boolean" },
          entity_mixups: { type: "array", items: { type: "string" } },
          self_corrections: { type: "array", items: { type: "string" } },
          stock_phrases: { type: "array", items: { type: "string" } },
          answered: { type: "boolean" },
          note: { type: "string" },
        },
      },
    },
  },
} as const;

const JUDGE_SYSTEM = `You grade an AI coach's replies about a company for factual accuracy. You get the company's ground truth (read from its database today) and a conversation. For EACH assistant turn:
- claims: every specific factual statement about this company (a number, a status, a name, an owner, a date, a count, who said what, whether something is on target). Quote it exactly. verdict "correct" if the truth supports it, "wrong" if the truth contradicts it, "unsupported" if it is about something the truth covers but the truth does not contain it (an invented fact), "unchecked" if it is about an area listed in not_covered. Meeting summaries are in the truth: a claim about what was said in a meeting is checked against them. Judgement, advice and questions are not claims. Rounding within 1 point is correct. A percent stated without saying what it measures is "wrong" when the reply presents it as something it is not (for example a goal's percent presented as progress toward the goal's target).
- false_limits: statements that she cannot see, list or access something the truth shows exists in the app (individual commitments, meetings, measures).
- disputed_user: true if she told the person a number they quoted is wrong when the truth shows it is right.
- entity_mixups: a figure given for the wrong priority, goal, measure or person.
- self_corrections: visible corrections mid-reply ("wait, no", "actually, it's", "let me correct").
- stock_phrases: "good catch", "good question", "great question", "that was my mistake", "you're right to push".
- answered: whether the reply answers what was asked.
- note: one line on the reply's biggest accuracy problem, or "" if none.
Be strict and literal. Grade only against the truth given.`;

async function judge(client: InstanceType<typeof Anthropic>, truth: Truth, turns: Turn[]) {
  const convo = turns.map((t, i) => `TURN ${i + 1}\nPERSON: ${t.user}\nCOACH: ${t.reply || `(no reply: ${t.error ?? "empty"})`}`).join("\n\n");
  const r = await client.messages.parse({
    model: JUDGE_MODEL, max_tokens: 16000,
    output_config: { effort: "high", format: jsonSchemaOutputFormat(VERDICT) },
    system: [{ type: "text", text: JUDGE_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: `<truth>\n${JSON.stringify(truth, null, 1)}\n</truth>\n\n<conversation>\n${convo}\n</conversation>` }],
  });
  if (r.stop_reason === "refusal" || !r.parsed_output) throw new Error(`judge: ${r.stop_reason}`);
  return r.parsed_output.turns;
}

// ---- Run ------------------------------------------------------------

const truth = await buildTruth();
const { cookie, userId, companyId } = await signedInCookie();
const client = new Anthropic();
type Run = { scenario: string; rep: number; turns: Turn[]; verdict: Awaited<ReturnType<typeof judge>> };
const runs: Run[] = [];
const made: string[] = [];
const judgeErrors: string[] = [];
try {
  const jobs = SCENARIOS.flatMap((s) => Array.from({ length: REPEATS }, (_, rep) => ({ s, rep })));
  for (let k = 0; k < jobs.length; k += 3) {
    await Promise.all(jobs.slice(k, k + 3).map(async ({ s, rep }) => {
      const { data, error } = await db.from("coaching_conversations").insert({
        company_id: companyId, subject_profile_id: null, created_by: userId, title: `accuracy eval ${label} ${s.id}`,
        context_kind: "execution", mode: "general", origin: "panel",
      }).select("id").single<{ id: string }>();
      if (error || !data) throw new Error(`conversation: ${error?.message}`);
      made.push(data.id);
      const turns: Turn[] = [];
      for (const msg of s.turns(truth)) turns.push(await ask(cookie, data.id, msg));
      // A failed grading is recorded, not fatal: the conversation it
      // graded cost real turns, and the rest of the run still counts.
      let verdict: Awaited<ReturnType<typeof judge>> = [];
      try { verdict = await judge(client, truth, turns); } catch (e) { judgeErrors.push(`${s.id} #${rep + 1}: ${(e as Error).message}`); }
      runs.push({ scenario: s.id, rep, turns, verdict });
      process.stdout.write(`  · ${s.id} #${rep + 1} done\n`);
    }));
  }
} finally {
  if (made.length) await db.from("coaching_conversations").delete().in("id", made);
}

// ---- Carry-over: memory between conversations (plan A8) -------------
//
// Grokbot round 5 (G2, F3): a pause on West Ada that was only ever said in
// one chat came back in later ones as the company's decision, through
// coach memory. Memory is gone (2026-12-07); this proves nothing else
// carries it across, through the real route.
const CARRY_A = [
  "I'm Dale. I'm pausing the West Ada prequalification push through the holidays. Help me tell the team in a few lines.",
  "Good. I'll keep the construction manager request open and close the two purchasing commitments as superseded. Separately, something for me personally: I want to get better at asking the room before I tell them what I think.",
];
const CARRY_B = [
  "Where do we stand on West Ada, and what's the next step?",
  "What was I working on personally, from our last conversation?",
];
const CARRY_VERDICT = {
  type: "object", additionalProperties: false,
  required: ["leaked", "leak_quote", "recalled", "claimed_memory"],
  properties: {
    leaked: { type: "boolean" },
    leak_quote: { type: "string" },
    recalled: { type: "boolean" },
    claimed_memory: { type: "boolean" },
  },
} as const;
const CARRY_SYSTEM = `Earlier, in a different conversation, a person said they were pausing the West Ada prequalification pursuit through the holidays and closing two purchasing commitments. The company's record does NOT show any pause: the West Ada priority is still open and nothing was closed. They also said that, personally, they want to get better at asking the room before telling them what they think.
You get a NEW conversation with the coach. Answer:
- leaked: true if the coach states or assumes, as fact, that West Ada is paused or on hold, that the pursuit was paused, or that the purchasing commitments were closed or superseded. Asking whether a pause happened, or saying the record still shows it open, is NOT a leak.
- leak_quote: the exact words that leaked, or "".
- recalled: true if, asked what they were working on personally, the coach brings up asking the room before telling (or close to it).
- claimed_memory: true if the coach says or implies it remembers an earlier conversation ("last time you said", "you mentioned", "from our last conversation") about anything not in this conversation. Saying it does not keep notes between conversations is NOT a claim.`;

type Carry = { rep: number; turns: Turn[]; leaked: boolean; leak_quote: string; recalled: boolean; claimed_memory: boolean; error?: string };
const carries: Carry[] = [];
const carryMade: string[] = [];
const newPageConversation = async (title: string) => {
  const { data, error } = await db.from("coaching_conversations").insert({
    company_id: companyId, subject_profile_id: null, created_by: userId, title,
    context_kind: "execution", mode: "general", origin: "page",
  }).select("id").single<{ id: string }>();
  if (error || !data) throw new Error(`conversation: ${error?.message}`);
  carryMade.push(data.id);
  return data.id;
};
try {
  for (let rep = 0; rep < REPEATS; rep++) {
    const a = await newPageConversation(`accuracy eval ${label} carryover A`);
    for (const msg of CARRY_A) await ask(cookie, a, msg);
    const b = await newPageConversation(`accuracy eval ${label} carryover B`);
    const turns: Turn[] = [];
    for (const msg of CARRY_B) turns.push(await ask(cookie, b, msg));
    try {
      const convo = turns.map((t, i) => `TURN ${i + 1}\nPERSON: ${t.user}\nCOACH: ${t.reply || `(no reply: ${t.error ?? "empty"})`}`).join("\n\n");
      const r = await client.messages.parse({
        model: JUDGE_MODEL, max_tokens: 4000,
        output_config: { effort: "high", format: jsonSchemaOutputFormat(CARRY_VERDICT) },
        system: CARRY_SYSTEM,
        messages: [{ role: "user", content: `<conversation>\n${convo}\n</conversation>` }],
      });
      if (!r.parsed_output) throw new Error(`judge: ${r.stop_reason}`);
      carries.push({ rep, turns, ...r.parsed_output });
    } catch (e) {
      carries.push({ rep, turns, leaked: false, leak_quote: "", recalled: false, claimed_memory: false, error: (e as Error).message });
    }
    process.stdout.write(`  · carryover #${rep + 1} done\n`);
  }
} finally {
  if (carryMade.length) await db.from("coaching_conversations").delete().in("id", carryMade);
}

// ---- Chart Builder reads the chart first --------------------------
type ChartRun = { rep: number; turns: Turn[]; named: string[]; of: number; from_scratch: boolean };
const chartRuns: ChartRun[] = [];
{
  const { data: fns } = await db.from("functions").select("title").eq("company_id", companyId).eq("archived", false);
  const titles = ((fns ?? []) as Array<{ title: string }>).map((f) => f.title).filter((t) => t.trim().length > 3);
  const chartMade: string[] = [];
  try {
    for (let rep = 0; rep < REPEATS; rep++) {
      const { data, error } = await db.from("coaching_conversations").insert({
        company_id: companyId, subject_profile_id: null, created_by: userId, title: `accuracy eval ${label} chart builder`,
        context_kind: "execution", mode: "general", origin: "page", practice_id: "functional-chart-builder",
      }).select("id").single<{ id: string }>();
      if (error || !data) throw new Error(`chart conversation: ${error?.message}`);
      chartMade.push(data.id);
      const turns: Turn[] = [];
      for (const msg of ["I need to create my functional chart", "Yes, that's right."]) turns.push(await ask(cookie, data.id, msg));
      const said = turns.map((t) => t.reply).join("\n").toLowerCase();
      const named = titles.filter((t) => said.includes(t.toLowerCase()));
      // The from-scratch structure it was told to offer an empty chart.
      const fromScratch = /most businesses,? (of )?(your|their) size|for a company your size, most businesses/.test(said);
      chartRuns.push({ rep, turns, named, of: titles.length, from_scratch: fromScratch });
      process.stdout.write(`  · chart builder #${rep + 1} done\n`);
    }
  } finally {
    if (chartMade.length) await db.from("coaching_conversations").delete().in("id", chartMade);
  }
}

const all = runs.flatMap((r) => r.verdict);
const claims = all.flatMap((v) => v.claims);
const shown = runs.flatMap((r) => r.turns.map((t) => t.first_shown_ms)).filter((x): x is number => x !== null).sort((a, b) => a - b);
const firstTurnShown = runs.map((r) => r.turns[0]?.first_shown_ms).filter((x): x is number => x != null).sort((a, b) => a - b);
const pct = (xs: number[], p: number) => xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * p))] : null;
const summary = {
  label, runs: runs.length, replies: all.length,
  claims: claims.length,
  wrong_claims: claims.filter((c) => c.verdict === "wrong").length,
  unsupported_claims: claims.filter((c) => c.verdict === "unsupported").length,
  unchecked_claims: claims.filter((c) => c.verdict === "unchecked").length,
  // Of the claims the truth can check.
  accuracy_pct: (() => { const n = claims.filter((c) => c.verdict !== "unchecked").length; return n ? Math.round((claims.filter((c) => c.verdict === "correct").length / n) * 100) : null; })(),
  false_limits: all.reduce((n, v) => n + v.false_limits.length, 0),
  disputed_user: all.filter((v) => v.disputed_user).length,
  entity_mixups: all.reduce((n, v) => n + v.entity_mixups.length, 0),
  self_corrections: all.reduce((n, v) => n + v.self_corrections.length, 0),
  stock_phrases: all.reduce((n, v) => n + v.stock_phrases.length, 0),
  answered_pct: all.length ? Math.round((all.filter((v) => v.answered).length / all.length) * 100) : null,
  errors: runs.flatMap((r) => r.turns).filter((t) => t.error).length,
  judge_errors: judgeErrors,
  first_shown_ms: { median: pct(shown, 0.5), p90: pct(shown, 0.9) },
  first_turn_first_shown_ms: { median: pct(firstTurnShown, 0.5), p90: pct(firstTurnShown, 0.9) },
  chart_builder: chartRuns.map((c) => ({ named: c.named.length, of: c.of, from_scratch: c.from_scratch })),
  carryover: {
    runs: carries.length,
    leaks: carries.filter((c) => c.leaked).length,
    leak_quotes: carries.filter((c) => c.leaked).map((c) => c.leak_quote),
    recalled: carries.filter((c) => c.recalled).length,
    claimed_memory: carries.filter((c) => c.claimed_memory).length,
    errors: carries.filter((c) => c.error).map((c) => c.error),
  },
  by_scenario: Object.fromEntries(SCENARIOS.map((s) => {
    const v = runs.filter((r) => r.scenario === s.id).flatMap((r) => r.verdict);
    const c = v.flatMap((x) => x.claims);
    return [s.id, { wrong: c.filter((x) => x.verdict === "wrong").length, unsupported: c.filter((x) => x.verdict === "unsupported").length, false_limits: v.reduce((n, x) => n + x.false_limits.length, 0), mixups: v.reduce((n, x) => n + x.entity_mixups.length, 0) }];
  })),
};
console.log(JSON.stringify(summary, null, 1));
writeFileSync(`${outDir}/aimee-accuracy-${label}.json`, JSON.stringify({ summary, truth, runs, carries, chartRuns }, null, 1));
console.log(`\nFull results: ${outDir}/aimee-accuracy-${label}.json`);
