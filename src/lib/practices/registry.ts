import "server-only";
import { TEST_AGENT_CODE_CHIP, TEST_AGENT_ID, TEST_ONLY_FEATURE } from "./test-agent";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { PracticeCategory } from "./categories";
import type { Role } from "@/lib/types";
import type { ModuleFeature } from "@/lib/subscriptions/service";

// Practices are prompt modules layered onto the existing coaching
// infrastructure. Same chat UI, same streaming, same tools, same
// privacy model. Adding a practice is a registry entry plus a prompt
// file at the referenced path — no other code changes required.
//
// Every practice ships with:
//   * a stable id used as the DB value and URL/registry key
//   * a title for cards, chips, and the muted prefix in the list
//   * a one-sentence description used on the entry card
//   * a promptFile path (relative to repo root) — appended verbatim
//     to the base leadership coach prompt when this practice runs
//   * optional opening chips shown on the empty-chat setup step
//
// The registry is a plain typed array so it can be imported from
// both server components (prompt assembly) and passed as JSON to
// client components (entry cards, chip lists).

// Re-export categories so consumers that already import from this
// module keep working; new code can import from ./categories directly
// when only categories are needed (client components should, to avoid
// pulling in server-only fs code).
export { PRACTICE_CATEGORIES } from "./categories";
export type { PracticeCategory } from "./categories";

// Card names and the tag -> card map live in ./output-cards,
// which has no imports, because ChatView is a client component and
// this file is server-only. Re-exported so existing callers are
// unaffected.
export type { OutputCardName } from "./output-cards";
export { OUTPUT_CARD_BY_TAG } from "./output-cards";

export type Practice = {
  id: string;
  title: string;
  description: string;
  category: PracticeCategory;
  promptFile: string;
  chips?: readonly string[];
  // ---- Assembly + launch behavior (added when the third practice
  // introduced the need for a voice-only base, a scripted opener,
  // and a role gate). Every existing practice declares these
  // explicitly rather than relying on defaults so the registry
  // reads as a full contract at a glance.
  //
  // basePromptMode
  //   "full_coach" — the current behavior: aims-voice.md is spliced
  //   into leadership-coach.md so the practice runs on top of the
  //   full coaching spine + diagnostic modes + patterns.
  //   "voice_only" — only aims-voice.md is loaded as the base. Use
  //   when the practice is a guided flow that shouldn't inherit
  //   the coach's diagnostic escalation, spine steps, or patterns-
  //   to-watch-for content (e.g., a structural chart builder).
  basePromptMode: "full_coach" | "voice_only";
  // skipSetup
  //   When true, launching the practice bypasses the partner picker
  //   and the empty-chat setup step; the conversation opens with
  //   the scriptedOpener (if any) already showing.
  skipSetup: boolean;
  // scriptedOpener
  //   When present, launching the practice persists this string as
  //   the first assistant message with NO API call. The model sees
  //   it in history from turn two onward. Kept in the registry so
  //   the opener is versioned alongside the prompt file.
  scriptedOpener?: string;
  // firstTurn
  //   Controls what happens the moment an agent is attached to a
  //   thread (via the composer's Agent picker, a deep-link, or the
  //   /ask-aimee/new?agent= route):
  //   "scripted" — persist scriptedOpener as the first assistant
  //     message with zero API calls. Cheap, deterministic. Requires
  //     a scriptedOpener to be present.
  //   "generate" — call the model with the practice's system prompt
  //     and a synthetic "introduce yourself and start" instruction.
  //     Streams a fresh opener each time. More expressive; costs one
  //     Anthropic turn per selection. No scriptedOpener needed (any
  //     one that IS present is ignored — the prompt is authoritative).
  //   Omitted — no opener runs; the empty state renders as it does
  //     today for a plain Ask Aimee thread.
  firstTurn?: "scripted" | "generate";
  // allowedRoles
  //   When present, the practice card is hidden from and the launch
  //   URL rejects anyone whose role isn't in the list. For aims_guide
  //   the launcher additionally checks the caller has an assignment
  //   to the scoped company; unscoped guides fall to the same denial.
  //   Absent means all members.
  allowedRoles?: readonly Role[];
  // tools
  //   Tools registered for THIS practice and nowhere else. The
  //   general coach's tool list is built by buildCoachTools and is
  //   unchanged; these are added on top when this practice is the
  //   one running.
  //
  //   Per-practice rather than global because a tool the model can
  //   always see is a tool it will sometimes reach for. The chart
  //   and the Foundation are the Role Description Builder's working
  //   material and nobody else's, and a coach that can list every
  //   function is a coach that will list every function.
  //
  //   String tags, not functions, so the registry stays
  //   serializable to the client components that render the picker.
  //   The route resolves them; an unknown tag is dropped rather
  //   than thrown, because a typo here should cost the agent a tool
  //   and not the conversation.
  tools?: readonly PracticeToolName[];
  // feature
  //   When present, the practice is hidden from the picker and its
  //   launch refused unless the scoped company has this feature.
  //   Absent means every company.
  //
  //   Added with the Role Description Creator, which had been
  //   DESCRIBED as feature-gated without being one: the card it
  //   writes to only renders for companies with role_descriptions,
  //   so a company without it could run the agent, press Save, and
  //   have the document land somewhere they cannot see.
  feature?: ModuleFeature;
  // pinnedOnly
  //   Opened only from its own page, pinned to the record it works on
  //   (SOAR-In: a workshop design, 0332). Left out of every agent list
  //   and picker, since a conversation started there would have nothing
  //   to work on.
  pinnedOnly?: boolean;
  // alsoFunctionLeads
  //   Admits anybody who heads up a function on this company's
  //   chart, on top of allowedRoles. A seat's Lead is usually a
  //   team_member, and a role description is a description of their
  //   own seat, so a list of platform roles cannot express who
  //   should reach this. The relationship can: they lead a function.
  //
  //   The write it unlocks is narrower than the agent. A lead saves
  //   the document for the function THEY lead; RLS says so in 0222
  //   and saveRoleDescriptionAction says so before the database is
  //   asked.
  alsoFunctionLeads?: boolean;
  // maxTokens
  //   Ceiling for one assistant turn, when the default is not
  //   enough. Absent means the route's default, which suits a
  //   conversational turn.
  //
  //   An agent that emits a whole DOCUMENT in one turn does not fit
  //   that shape. A role description is a dozen sections of prose
  //   and lists; at the default it came back cut off mid-sentence
  //   with no closing fence, which the card could only report as
  //   "didn't come back in a shape this card can read". The truncation
  //   is invisible in the stream — the text simply stops — so the
  //   symptom looks like a malformed payload and the remedy looks
  //   like re-emitting it, which truncates again.
  maxTokens?: number;
};

// The tool sets a practice may declare. Adding one means adding a
// builder to the resolver in the coach route.
export type PracticeToolName =
  | "get_foundation"
  | "list_functions"
  | "get_role_description"
  | "get_meeting_debrief";

export const PRACTICES: readonly Practice[] = [
  {
    id: "prepare-a-hard-conversation",
    title: "Prepare a hard conversation",
    description:
      "Address issues in a way that invites dialogue instead of defensiveness.",
    category: "Communication",
    promptFile: "prompts/practices/prepare-a-hard-conversation.md",
    chips: [
      "Someone isn't following through",
      "Something's off between us",
      "I need to reset expectations",
    ],
    basePromptMode: "full_coach",
    skipSetup: false,
  },
  {
    id: "navigate-emotionally-charged-conversation",
    title: "Navigate an emotionally charged conversation",
    description:
      "Handle a moment where someone is upset or reactive so they feel heard, using the LEAD Model.",
    category: "Communication",
    promptFile:
      "prompts/practices/navigate-emotionally-charged-conversation.md",
    chips: [
      "Someone on my team gets easily upset",
      "I keep making things worse when they're stressed",
      "I need to talk to someone who's already frustrated",
    ],
    basePromptMode: "full_coach",
    skipSetup: false,
  },
  {
    // Test-only (lib/practices/test-agent.ts): the E2E fixture companies
    // alone have its feature, so no real company's people see it.
    id: TEST_AGENT_ID,
    title: "E2E version test agent",
    description: "Used by the browser tests. Shown only inside the E2E fixture companies.",
    category: "Facilitation",
    promptFile: "prompts/practices/e2e-version-test.md",
    chips: [TEST_AGENT_CODE_CHIP],
    basePromptMode: "voice_only",
    skipSetup: false,
    feature: TEST_ONLY_FEATURE,
  },
  {
    id: "ask-better-questions",
    title: "Ask great questions",
    description:
      "Create generative questions that open up thinking and invite ownership.",
    category: "Facilitation",
    promptFile: "prompts/practices/ask-better-questions.md",
    chips: [
      "I have a conversation to prepare for",
      "I'm stuck on a limiting question",
      "Show me examples for a topic",
    ],
    basePromptMode: "full_coach",
    skipSetup: false,
  },
  {
    id: "functional-chart-builder",
    title: "Functional Chart Builder",
    description:
      "Build a clear accountability chart: the functions your business needs, before the people who fill them.",
    category: "People",
    promptFile: "prompts/practices/functional-chart-builder.md",
    chips: ["I need to create my functional chart"],
    basePromptMode: "voice_only",
    skipSetup: false,
    allowedRoles: ["company_admin", "system_admin", "aims_guide"],
    // The chart it is helping build. Without it, it proposed a chart
    // from scratch to a company that already had one (Grokbot round 4,
    // 2026-12-07).
    tools: ["list_functions"],
  },
  {
    id: "role-description",
    title: "Role Description Creator",
    description:
      "Create downloadable role descriptions that integrate company context like industry, and organizational culture.",
    category: "People",
    promptFile: "prompts/practices/role-description.md",
    // Two chips, because the second is a whole path the leader
    // would otherwise have to discover by answering "no" to the
    // first. A role that is not on the chart is a first-class case,
    // not an exception.
    chips: [
      "Write a role description for a seat on our Functional Chart",
      "Write a role description for a role that is not on the chart",
    ],
    basePromptMode: "voice_only",
    skipSetup: true,
    allowedRoles: ["company_admin", "system_admin", "aims_guide"],
    // get_role_description registers only when the conversation is
    // revising something, so a fresh interview never sees it.
    tools: ["get_foundation", "list_functions", "get_role_description"],
    // NOT feature-gated. role_descriptions gates the surfaces this
    // agent replaced — decision rights, competency indicators, the
    // generator page — and that flag is being switched off fleet-
    // wide (0223). Tying the agent to it would take the agent down
    // with them. Who can reach it is a question about the person:
    // the three roles below, plus anyone who heads up a function.
    alsoFunctionLeads: true,
    // The assembled document, measured: ~6KB of JSON before the
    // prose sections are full length, and a revision carries every
    // untouched section through verbatim. 2000 truncated it twice in
    // a row.
    maxTokens: 8000,
  },
  {
    id: "guide-meeting-debrief",
    title: "Debrief a meeting",
    description:
      "Talk through what the last leadership meeting showed about how the team is working, and decide what to carry into the next one.",
    // Facilitation, not People. The conversation is about how the
    // meeting ran, which is the same question the facilitation
    // review in the summary asks.
    category: "Facilitation",
    promptFile: "prompts/practices/guide-meeting-debrief.md",
    // No chips and no setup. Nobody arrives here from the picker
    // looking for a topic: they arrive from a notification about one
    // specific meeting, and the agent already knows which.
    basePromptMode: "full_coach",
    skipSetup: true,
    // SCRIPTED, both ways in. From a Guide invitation the first turn
    // is the invitation's own line, supplied at launch by the nudge
    // page (practices/create.ts): written and checked when it was
    // raised, and read by its recipient before they clicked. No new
    // invitations are sent (0329). This line
    // is the other way in, the agent list, where no meeting is
    // attached and get_meeting_debrief is not available, so there is
    // nothing meeting-specific a generated opener could say.
    //
    // It was "generate" until 2026-09-28. The generated opener had to
    // avoid repeating the line the reader had just read, and in
    // doing so kept leaving its subject, turning its strength into a
    // post-mortem, or breaking voice rules the line had already been
    // held to.
    firstTurn: "scripted",
    scriptedOpener:
      "I talk through a leadership meeting with you once its summary is written. What happened in your last one that you want to think through?",
    // Company admins, guides and system admins. Until 0329 the AiMS
    // champion too; the seat is retired.
    allowedRoles: ["company_admin", "system_admin", "aims_guide"],
    // Registers only when the conversation is pinned to a meeting,
    // which the nudge's open path always does.
    tools: ["get_meeting_debrief"],
  },
  {
    // Jeff Bouwman's AiMS Vivid Vision Coach, brought over from a
    // custom GPT (Jason, 2026-10-27). His conversation and document,
    // except that it reads the purpose, values, strengths and ideal
    // customer from the One-Page Plan rather than asking for them, and
    // carries on without a purpose or values instead of stopping.
    id: "vivid-vision",
    title: "Vivid Vision Coach",
    description:
      "Create a 10-year Vivid Vision: a vivid picture of the company you're building, written as if it's already happening, and saved to your One-Page Plan.",
    category: "Strategy",
    promptFile: "prompts/practices/vivid-vision.md",
    chips: [
      "Guide my leadership team through a 10-year vivid vision",
      "I'm the owner. Help me create a vivid vision on my own",
      "Turn our purpose and strengths into a vivid vision",
    ],
    // The prompt is the flow, as for the Role Description Creator.
    basePromptMode: "voice_only",
    skipSetup: true,
    // The people who can edit the One-Page Plan, which is where the
    // finished vision is saved (Jason, 2026-10-27).
    allowedRoles: ["company_admin", "system_admin", "aims_guide"],
    // No tools (2026-11-03). Everything it reads from AiMS-HQ is in
    // <company_context> on every turn (coach/context.ts), focus areas
    // and ideal client included. get_foundation's result lived for
    // one reply, and by question 8 the agent had lost it.
    tools: [],
    // The finished document is 1,000 to 1,500 words, and a revision
    // writes it all again.
    maxTokens: 8000,
  },
  {
    // SOAR-In (Jason and Jeff, 2026-11-29): designs a strategic planning
    // workshop phase by phase, Jackie Stavros' 5-I cycle. Opened from
    // step 3 of the AiMS process on AiMS Implementation, always pinned to
    // a workshop design (0332), whose transcripts and confirmed briefs
    // ride in the system prompt (coach/turn/setup.ts). Initiate is Jeff's
    // brief; the later phases come as he writes them.
    id: "soar-in",
    // Titled for the job: the conversation is with Aimee (Jason,
    // 2026-12-07: "rename SOAR-In to Aimee", the workshop agent only).
    title: "Workshop design",
    description:
      "Design your strategic planning workshop, one phase at a time, from your design calls and what AiMS already knows about the company.",
    category: "Strategy",
    promptFile: "prompts/practices/soar-in.md",
    basePromptMode: "voice_only",
    skipSetup: true,
    // It opens by reading the transcripts and the company, so its first
    // turn is written for this design.
    firstTurn: "generate",
    // System admins and coaches for now (Jason, 2026-11-29); company
    // admins come back with lib/workshop/access.ts.
    allowedRoles: ["system_admin", "aims_guide"],
    pinnedOnly: true,
    tools: [],
    maxTokens: 4000,
  },
] as const;

export function findPractice(id: string | null | undefined): Practice | null {
  if (!id) return null;
  return PRACTICES.find((p) => p.id === id) ?? null;
}

// Read the practice's prompt file from disk at request time. Kept
// as a small helper so prompt assembly stays declarative and the
// file-system dependency is localized here. Missing files throw so
// a bad registry entry surfaces loud instead of silently degrading
// the session to an unguided coach.
export async function loadPracticePrompt(practice: Practice): Promise<string> {
  const absolute = path.join(process.cwd(), practice.promptFile);
  const text = await fs.readFile(absolute, "utf8");
  return text.trim();
}
