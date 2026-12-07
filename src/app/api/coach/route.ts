import "server-only";

import { NextRequest } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { howToVideoBlock } from "@/lib/how-to/videos";
import { requireProfile } from "@/lib/auth/current-user";
import { reportError } from "@/lib/observability/report";
import { prepareTurn } from "@/lib/coach/turn/setup";
import { SURFACE, turnCheckFor } from "@/lib/coach/turn/checked-turn";
import { firstAssistantMessage, replyAfter } from "@/lib/coach/turn/persist";
import { generateTitleForConversation } from "@/lib/coach/turn/title";
import { encodeEvent, encodeHeartbeat, HEARTBEAT_MS, SSE_HEADERS, streamErrorResponse, streamSavedMessage } from "@/lib/coach/turn/sse";
import { friendlyTurnError, rawTurnError } from "@/lib/coach/turn/error-message";
import { buildMessages, withCacheMarks, passSeparator } from "@/lib/coach/turn/messages";
import { addUsage, textOf } from "@/lib/coach/turn/anthropic";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toolLabel } from "@/lib/coach/tool-labels";
import { HANDOFF_OPENER_PROMPT } from "@/lib/aimee/session-offers";
import { recordRuleBreak } from "@/lib/aimee/rule-breaks";
import { checkVoice, COUNTED, dropActuallyFromQuestions } from "@/lib/aimee/voice-check";
import { stripEmDashes } from "@/lib/voice/strip-dashes";
import { logCoachTokenUsage } from "@/lib/coach/usage";
import { logTurnShape, type TurnShape } from "@/lib/coach/turn-shape";
import { STRENGTH_CHECK_MODEL } from "@/lib/coach/strength-check";
import { resolveAgent } from "@/lib/practices/resolve";
import { resolveRuntimeConfig } from "@/lib/practices/version-config";
import { getAccessForConversation, type CoachingConversation, type CoachingMessage } from "@/lib/coach/service";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { ATTACHMENT_MAX_FILES, composeMessage, type Attachment } from "@/lib/coach/attachments";
import { DISPLAY_BLOCKS_NOTE } from "@/lib/aimee/display-blocks";

// POST /api/coach — streaming chat endpoint for the coaching feature.
//
// Wire behaviour:
//   1. Verify the caller can write to this conversation (RLS + role).
//   2. Persist the user message BEFORE calling the model so the
//      admin's typed message survives an API failure.
//   3. Assemble the fresh context blocks (company + person + coaching)
//      and prepend them to the running message history.
//   4. Stream the Anthropic response to the client via SSE.
//   5. On stream end, persist the complete assistant message.
//   6. If the assembly or API call fails, surface an inline error
//      event; do NOT rewrite or discard the user's message.
//
// Prompt caching: the static leadership-coach.md content lives in the
// system prompt with a cache breakpoint so re-sends inside a
// conversation hit the cache. The dynamic context blocks live in a
// leading user message, which stays uncached (changes every turn).

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // Node runtime for fs + Anthropic streaming.

type IncomingBody = {
  conversationId?: unknown;
  userMessage?: unknown;
  // Agent conversations only: files the leader attached, as read by
  // /api/coach/attachments. Saved inside the message (lib/coach/attachments.ts).
  attachments?: unknown;
  // From Aimee's panel only: { path, record: { pattern, id } | null }.
  // Shape-checked by parsePageContext; never a record's contents.
  pageContext?: unknown;
  // When true, don't persist a new user_message row; use the last
  // stored user message as the prompt. This is the retry path — the
  // admin's original message survived the API failure and is already
  // in the DB, so we mustn't insert a duplicate.
  retry?: unknown;
  // When true, kick off the practice's dynamic opener: no user
  // message is persisted; a synthetic "introduce yourself and
  // start" instruction seeds the model. Used by the composer's
  // Agent picker for practices with firstTurn='generate'. Ignored
  // unless the conversation has a practice_id AND no user turns.
  generateOpener?: unknown;
};

// Synthetic user turn used to seed the model when a practice is
// attached with firstTurn='generate'. Not shown in the UI (never
// persisted as a user row); lives only in the request-time
// message array.
const GENERATE_OPENER_PROMPT =
  "Open this conversation with the first question or step of the guided flow you're designed for. Do not introduce yourself or say your name: the page already says who you are. Keep the opener under 120 words.";

// Default ceiling for one assistant turn; an agent that emits a whole
// document in one turn declares its own in the registry (see
// Practice.maxTokens).
//
// 8000, from 2000 (2026-11-13). The model thinks by default and the
// thinking comes out of this same ceiling, so at 2000 a turn could
// spend all of it thinking and send nothing: the e2e for a remembered
// name got an empty bubble with `truncated: max_tokens` on every run,
// and on production 1 of 128 turns in the last 30 days stopped at
// exactly 2000 (9 more passed it across tool passes). The ceiling is
// a limit, not a charge: a turn bills what it uses, so an ordinary
// reply costs the same. Same trap as the short calls fixed in #458.
const MAX_TOKENS = 8000;
// Cap on the number of tool-loop iterations per user turn. Each
// iteration = one Anthropic call that may end in either a natural
// stop or a tool_use. The cap prevents a misbehaving prompt from
// looping tools indefinitely.
const MAX_TOOL_ITERATIONS = 4;

export async function POST(req: NextRequest): Promise<Response> {
  // Turn timing, logged with coach.turn_shape: setup before the model is
  // asked, and the wait until its first text.
  const startedAt = performance.now();
  const session = await requireProfile();
  // req.signal fires when the client disconnects (tab closed, nav away,
  // fetch abort). Threading it into every Anthropic call means an
  // abandoned request stops burning tokens instead of streaming to
  // completion into a dead connection.
  const abortSignal = req.signal;

  let body: IncomingBody;
  try {
    body = (await req.json()) as IncomingBody;
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const conversationId =
    typeof body.conversationId === "string" ? body.conversationId : "";
  const userMessage =
    typeof body.userMessage === "string" ? body.userMessage.trim() : "";
  const isRetry = body.retry === true;
  const isGenerateOpener = body.generateOpener === true;
  const attachments = parseAttachments(body.attachments);
  if (!conversationId) {
    return new Response("Missing conversationId", { status: 400 });
  }
  if (!isRetry && !isGenerateOpener && !userMessage && attachments.length === 0) {
    return new Response("Missing userMessage", { status: 400 });
  }

  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  // The conversation and the caller's access to it, read together
  // (2026-12-05): neither needs the other, and one after the other
  // cost a round trip on every turn.
  const [{ data: convo }, access] = await Promise.all([
    supabase
      .from("coaching_conversations")
      .select("*")
      .eq("id", conversationId)
      .maybeSingle<CoachingConversation>(),
    getAccessForConversation(conversationId, session.profile.id),
  ]);
  if (!convo) {
    return new Response("Conversation not found", { status: 404 });
  }
  // Belt-and-braces alongside RLS. Owner + write-share may post;
  // read-share may not (they get a legible 403 rather than a raw
  // policy denial from the insert below). Non-sharees get 403 too
  // — 404 would leak existence to a probe attempt.
  if (access !== "owner" && access !== "write") {
    return new Response("Forbidden", { status: 403 });
  }
  // Files go in agent conversations only (Jason, 2026-11-02).
  if (attachments.length > 0 && !convo.practice_id) {
    return new Response("Files can be attached in agent conversations only", { status: 400 });
  }

  // SETUP STARTS NOW, WHILE THE MESSAGE IS SAVED (2026-12-05). The
  // agent, the context, the help, the offers and the tools need
  // nothing from this turn's message, so they are read alongside the
  // save and the history read below instead of after them. Only the
  // messages wait for the history (prepareTurn). On the rare early
  // returns below (a saved opener, a failed save) the reads finish
  // unused and nothing is sent.
  const agentResolved = resolveAgent(convo.practice_id).then(async (practice) => ({
    practice,
    agentConfig: practice ? await resolveRuntimeConfig(practice, convo.agent_version_id ?? null) : null,
  }));
  let historyIn!: (rows: Array<Pick<CoachingMessage, "role" | "content">>) => void;
  const historyReady = new Promise<Array<Pick<CoachingMessage, "role" | "content">>>((resolve) => {
    historyIn = resolve;
  });
  const turnReady = prepareTurn({
    convo,
    session,
    supabase,
    access,
    agent: agentResolved,
    history: historyReady,
    isGenerateOpener,
    pageContext: body.pageContext,
  });
  // Awaited below; this only keeps a failure on an early return from
  // going unhandled.
  turnReady.catch(() => {});

  // ONE OPENER PER CONVERSATION. A second request to open a
  // conversation that already has one gets the saved opener back,
  // not a new one. Seen on dev, 2026-09-28: React's development
  // double-run of the chat page's effect sent the request twice. The
  // browser cancelled the first, the server finished it anyway, and
  // the champion's debrief opened with two openers asking the same
  // question. In production a double click or a refresh mid-reply
  // does the same. Checked again just before the save, below, for
  // two requests that both got past this point.
  if (isGenerateOpener) {
    const prior = await firstAssistantMessage(supabase, conversationId);
    if (prior) return streamSavedMessage(prior);
  }

  // Persist the user message immediately so it can't be lost if the
  // API call below fails. On retry the row already exists — reuse
  // it. On the opener-generation path there IS no user message;
  // the model gets a synthetic instruction that never touches the
  // DB, and userRow stays null.
  let userRow: CoachingMessage | null = null;
  if (isGenerateOpener) {
    // No-op — no user turn to persist.
  } else if (isRetry) {
    const { data: last } = await supabase
      .from("coaching_messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .eq("role", "user")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<CoachingMessage>();
    if (!last) {
      return new Response("No user message to retry", { status: 400 });
    }
    // The reply may already be saved: the connection dropped, the
    // server finished. Hand that back rather than asking again.
    const saved = await replyAfter(supabase, conversationId, last);
    if (saved) return streamSavedMessage(saved);
    userRow = last;
  } else {
    const { data: inserted, error: insertError } = await supabase
      .from("coaching_messages")
      .insert({
        conversation_id: conversationId,
        created_by: session.profile.id,
        role: "user",
        content: composeMessage(userMessage, attachments),
      })
      .select("*")
      .single<CoachingMessage>();
    if (insertError || !inserted) {
      return new Response("Couldn't save your message", { status: 500 });
    }
    userRow = inserted;
  }

  // Load the turn-by-turn history so the model sees the same thread
  // the UI shows. Only role + content leave the DB — id, created_by,
  // and timestamps aren't part of the prompt and shipping them was
  // ~40% of the payload weight. We also cap the window so a long
  // thread can't grow the request-time payload (and the model's
  // token budget) without bound; older turns drop off, but the
  // company/person context is re-injected every send and grounds
  // the model regardless.
  const HISTORY_LIMIT = 200;
  // The agent this conversation runs on, resolved above alongside the
  // save. Its config comes from the conversation's OWN pinned
  // version, never the agent's live pointer (version-config.ts).
  const [{ data: recentRows }, { practice, agentConfig }] = await Promise.all([
    supabase
      .from("coaching_messages")
      .select("role, content")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(HISTORY_LIMIT),
    agentResolved,
  ]);
  const history = (recentRows ?? [])
    .slice()
    .reverse() as Array<Pick<CoachingMessage, "role" | "content">>;

  // Opener-generation path needs a user turn in the message array
  // for the model to respond to (Anthropic messages must alternate
  // starting with user). Inject a synthetic instruction — never
  // persisted, only exists at request time. buildMessages will
  // prepend the standard context prefix to it just like any user
  // turn, so the model still sees the company/person blocks.
  if (isGenerateOpener) {
    // A session started from Aimee's offer opens from the summary the
    // person accepted, not with an introduction (aimee/session-offers.ts).
    history.push({
      role: "user",
      content: convo.handoff_summary ? HANDOFF_OPENER_PROMPT : GENERATE_OPENER_PROMPT,
    });
  }

  // First exchange = the one user row we just inserted, no assistant
  // row yet. When the cap is reached this is trivially false; when
  // it isn't, the counts match the true totals. Opener-generation
  // is NOT a "first exchange" for auto-title purposes — the leader
  // hasn't actually spoken yet.
  const isFirstExchange =
    !isGenerateOpener &&
    history.filter((m) => m.role === "user").length === 1 &&
    history.filter((m) => m.role === "assistant").length === 0;

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return streamErrorResponse(
      "Coach isn't configured yet — ANTHROPIC_API_KEY is missing on the server."
    );
  }
  historyIn(history);
  const { model, system, messages, tools, toolDefs, checkedTurn, isFirstPlainReply, howTo } = await turnReady;
  const client = new Anthropic({ apiKey });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const preStreamMs = Math.round(performance.now() - startedAt);
      let firstTextAt: number | null = null;
      // When the person first SAW text, which on a held-back turn is
      // long after the model wrote it (first_text_ms).
      let firstShownAt: number | null = null;
      const show = (text: string) => {
        firstShownAt ??= performance.now();
        controller.enqueue(encodeEvent("delta", { text }));
      };
      let retried = false;
      let checkMs: number | null = null;
      let retryMs: number | null = null;
      // Keep-alive while the turn is silent; stopped when it ends.
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encodeHeartbeat());
        } catch {
          clearInterval(heartbeat);
        }
      }, HEARTBEAT_MS);
      try {
        controller.enqueue(
          encodeEvent("ready", { userMessageId: userRow?.id ?? null })
        );

        // Tool loop. Each iteration streams one Anthropic response;
        // if it ends in tool_use we execute the tools, append the
        // assistant + tool_result turns to the running messages, and
        // loop. Otherwise we're done and persist.
        let currentMessages: Anthropic.MessageParam[] = messages;
        let displayNoteSent = false;
        let howToShown = false;
        let combinedAssistantText = "";
        let finalUsage: Anthropic.Usage | null = null;
        // Accumulate token usage across every tool-loop iteration so
        // the usage log records one row per user-visible turn no
        // matter how many round-trips of tool calls happened
        // underneath. finalUsage above still holds only the last
        // iteration's usage (returned to the client via the done
        // event) — keep that shape for backwards compatibility.
        // WHAT THE TURN SPENT ITSELF ON.
        //
        // Reconstructed by arithmetic the first time somebody asked
        // why a turn took so long: 3,572 billed output tokens
        // against a 215 word answer, with nothing logged in between.
        // The ratio was the only clue, and it could not say WHICH
        // tool. This records it.
        const toolTally: Array<{ name: string; inputBytes: number }> = [];
        let iterations = 0;
        // Per iteration, because the decision this feeds needs to
        // know which pass cost what.
        const iterationShape: Array<{
          iteration: number;
          output_tokens: number;
          stop_reason: string | null;
          // Time to the pass's first token and its whole length, and
          // how much of its prompt came from the cache: what a slow
          // turn is made of, pass by pass.
          ttft_ms: number | null;
          ms: number;
          input_tokens: number;
          cache_read: number;
          cache_write: number;
        }> = [];
        const toolMs: Array<{ name: string; ms: number }> = [];

        const turnUsage = {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        };

        for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
          iterations += 1;
          let passStarted = false;
          let passSep = "";

          // ---- WHAT THIS PASS IS, AND WHY WE RECORD IT ----------
          //
          // Sonnet 5 thinks by default. Thinking tokens bill at
          // output rates and arrive as thinking_delta events, which
          // this route does not forward — so they are invisible by
          // construction. Measured on one real turn: 3,572 billed
          // output tokens against a 215 word answer.
          //
          // The obvious move is to disable thinking on the first
          // pass, where the model is only deciding WHICH lookup to
          // run. Measured against the same prompt shape:
          //
          //   default   first token 2,441ms   295 output tokens
          //   disabled  first token   614ms   123 output tokens
          //
          // It is NOT done here, on purpose. A turn that needs no
          // lookup answers on the first pass, and disabling thinking
          // there would take the reasoning off answers as well as
          // off tool selection. How often that happens is not
          // knowable from the code, and the coach is the product —
          // so the split is measured before it is traded.
          //
          // iterationShape below is that measurement. When the
          // traffic says most turns look something up, the trade is
          // nearly free and can be made deliberately.
          //
          // (budget_tokens is not an option either way: Sonnet 5
          // rejects `thinking.type.enabled` outright.)
          const messageStream = client.messages.stream(
            {
              model,
              max_tokens: agentConfig?.maxTokens ?? MAX_TOKENS,
              system,
              messages: withCacheMarks(currentMessages),
              tools: toolDefs,
              // Low effort on the first pass was tried in phase 1c
              // (2026-12-07) and reverted: with it, she skipped lookups
              // she needed (27 of 34 eval turns looked something up, 20
              // with it) and answered less (74% to 62%).
              // The last pass may not call a tool. A call there used to
              // run, have its result thrown
              // away, and leave an empty reply saved with no word to
              // the person. Now the last pass always answers.
              ...(iter === MAX_TOOL_ITERATIONS - 1 && toolDefs.length > 0
                ? { tool_choice: { type: "none" as const } }
                : {}),
            },
            { signal: abortSignal }
          );

          const passStartedAt = performance.now();
          let passFirstTokenAt: number | null = null;
          for await (const event of messageStream) {
            if (event.type === "content_block_delta" || event.type === "content_block_start") passFirstTokenAt ??= performance.now();
            if (
              event.type === "content_block_delta" &&
              event.delta.type === "text_delta"
            ) {
              firstTextAt ??= performance.now();
              // The first text of a pass that follows another's gets a
              // break before it, on screen and in what is saved.
              if (!passStarted) {
                passStarted = true;
                passSep = passSeparator(combinedAssistantText, event.delta.text);
                if (passSep && !checkedTurn) show(passSep);
              }
              // A CHECKED TURN IS BUFFERED, NOT STREAMED (see
              // checkedTurn above). A banned phrase or an invented
              // quote cannot be fixed mid-stream without the text
              // changing under somebody's eyes, which is worse than
              // the fault. Held back, the turn can be checked and
              // rewritten before anybody has read a word of it.
              if (!checkedTurn) show(event.delta.text);
            }
          }

          const final = await messageStream.finalMessage();
          const textThisTurn = textOf(final.content);
          if (!passStarted) passSep = passSeparator(combinedAssistantText, textThisTurn);
          combinedAssistantText += (textThisTurn ? passSep : "") + textThisTurn;
          finalUsage = final.usage;
          addUsage(turnUsage, final.usage);
          iterationShape.push({
            iteration: iter,
            output_tokens: final.usage.output_tokens ?? 0,
            stop_reason: final.stop_reason ?? null,
            ttft_ms: passFirstTokenAt === null ? null : Math.round(passFirstTokenAt - passStartedAt),
            ms: Math.round(performance.now() - passStartedAt),
            input_tokens: final.usage.input_tokens ?? 0,
            cache_read: final.usage.cache_read_input_tokens ?? 0,
            cache_write: final.usage.cache_creation_input_tokens ?? 0,
          });

          // THE MODEL RAN OUT OF ROOM. Said out loud rather than
          // left to be inferred: a turn that hits the ceiling stops
          // mid-token, with no marker and no closing fence, so every
          // downstream reader sees a malformed payload and guesses
          // at why. The card guesses from a missing closing brace,
          // which is a heuristic; this is the fact.
          if (final.stop_reason === "max_tokens") {
            console.warn(
              `coach: turn hit max_tokens (conversation=${conversationId}` +
                `, practice=${practice?.id ?? "none"}` +
                `, cap=${agentConfig?.maxTokens ?? MAX_TOKENS})`
            );
            controller.enqueue(encodeEvent("truncated", { reason: "max_tokens" }));
          }

          if (final.stop_reason !== "tool_use") break;

          // Execute every tool_use block from this response and
          // continue the conversation with the tool_result blocks.
          const toolUses = final.content.filter(
            (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
          );

          // SAY WHAT IS HAPPENING. An iteration that ends in tool_use
          // has produced no text, so without this the screen sits
          // blank for a whole model call plus the tool round trip.
          // Emitted BEFORE the handlers run, because the point is to
          // cover the wait, not to report it afterwards.
          for (const tu of toolUses) {
            toolTally.push({
              name: tu.name,
              inputBytes: JSON.stringify(tu.input ?? {}).length,
            });
            controller.enqueue(
              encodeEvent("tool", { name: tu.name, label: toolLabel(tu.name) })
            );
          }

          const toolResults: Anthropic.ToolResultBlockParam[] = await Promise.all(
            toolUses.map(async (tu) => {
              const tool = tools.find((t) => t.definition.name === tu.name);
              let payload: unknown;
              const toolStartedAt = performance.now();
              if (!tool) {
                payload = { status: "error", message: `unknown tool: ${tu.name}` };
              } else {
                try {
                  payload = await tool.handler(tu.input);
                } catch {
                  // Tools shouldn't throw for expected states, but if
                  // one does, return a safe error shape rather than
                  // killing the whole stream.
                  payload = { status: "error", message: "tool execution failed" };
                }
              }
              toolMs.push({ name: tu.name, ms: Math.round(performance.now() - toolStartedAt) });
              return {
                type: "tool_result",
                tool_use_id: tu.id,
                content: JSON.stringify(payload),
              };
            })
          );

          // A HOW-TO VIDEO ABOVE THE REPLY (lib/how-to/videos.ts). Chosen
          // by the help search, not the model, and sent the moment it is
          // known so the card is there before her text; a checked turn
          // shows it with the reply. Saved at the top of the reply below.
          if (howTo.taskKey && !howToShown) {
            howToShown = true;
            if (!checkedTurn) show(howToVideoBlock(howTo.taskKey));
          }

          // THE DISPLAY BLOCKS RIDE WITH WHAT SHE LOOKED UP (2026-11-29;
          // docs/aimee-rules.md rule 15). Quick replies and the records
          // card are about data, so how to write them arrives after her
          // first lookup on a turn and never otherwise. In the system
          // prompt it was read on every reply and measured worse: over
          // six first-reply evals a side, sent back 50 to 55 and rule
          // breaks 103 to 115. Once per turn, after the results.
          const withNote = !displayNoteSent;
          displayNoteSent = true;
          currentMessages = [
            ...currentMessages,
            { role: "assistant", content: final.content },
            {
              role: "user",
              content: withNote
                ? [...toolResults, { type: "text", text: DISPLAY_BLOCKS_NOTE }]
                : toolResults,
            },
          ];
        }

        let assistantText = combinedAssistantText.trim();

        // ---- AN ORDINARY REPLY: DASHES OUT, THE REST COUNTED -----
        //
        // It streamed, so it was read as it arrived and cannot be
        // retried (Jason, 2026-09-29). Dashes come out of the saved
        // text here and of the shown text in ChatView, so the two
        // agree. Every voice rule still broken is counted, never
        // retried (voice-check.ts COUNTED, rule-breaks.ts).
        if (!checkedTurn && assistantText.length > 0) {
          assistantText = stripEmDashes(assistantText);
          const { rules } = checkVoice(assistantText, COUNTED, {
            userText: [...history].reverse().find((m) => m.role === "user")?.content ?? "",
          });
          if (rules.length > 0) {
            void recordRuleBreak(supabase, {
              companyId: convo.company_id,
              profileId: session.profile.id,
              role: session.profile.role,
              conversationId,
              // The first reply streams now and is counted as its own
              // surface, so its rate stays comparable (phase 1c).
              surface: isFirstPlainReply ? "first_reply" : "conversation",
              origin: convo.origin === "panel" ? "panel" : "page",
              practiceId: practice?.id ?? null,
              rules,
            });
          }
        }
        // Set when a parallel request saved this conversation's opener
        // first (the check just before the save).
        let savedOpener: CoachingMessage | null = null;

        // ---- ONE RETRY, ON A CHECKED TURN --------------------------
        //
        // The rules are in the prompt and the model breaks them
        // anyway, in small habitual ways rather than in sentences it
        // chose. "What made that reframe LAND in the room" came out
        // of a turn whose prompt banned "land" by name.
        //
        // Named back to it rather than repeated at it: the rules
        // were already there and were already ignored, so the retry
        // quotes the offending phrase instead.
        //
        // No tools on the retry. It already holds every tool result
        // in currentMessages; it is rewriting a paragraph, not
        // gathering anything.
        if (checkedTurn && assistantText.length > 0) {
          const check = await turnCheckFor(checkedTurn, supabase, convo, {
            client,
            userText: [...history].reverse().find((m) => m.role === "user")?.content ?? "",
            // The strength check's own calls (a smaller model), logged
            // as part of this turn at that model's rates. Every cost
            // report sums all rows whatever their purpose, and turns are
            // counted from messages, so "turn" adds the cost without a
            // new purpose (which would need a fleet migration).
            logUsage: (usage) =>
              void logCoachTokenUsage({
                conversationId,
                companyId: convo.company_id,
                purpose: "turn",
                model: STRENGTH_CHECK_MODEL,
                usage,
              }),
          });
          // "actually" out of her questions first, by code: no retry
          // for one word (voice-check.ts).
          assistantText = dropActuallyFromQuestions(assistantText);
          const checkStartedAt = performance.now();
          const first = await check(assistantText);
          // Both checks, when a retry needs a second: what the person
          // waited on checking, whichever attempt is shown.
          checkMs = Math.round(performance.now() - checkStartedAt);
          let kept = first;
          if (first.faults.length > 0) {
            console.log(
              `[coach] ${checkedTurn} retry for ${conversationId}: ${first.rules.join(", ")}`
            );
            retried = true;
            try {
              // The same tools and cached instructions as the turn, with
              // tool calls switched off: the retry reuses the cache (it
              // paid the whole prompt uncached before, ~15k tokens) and
              // still looks nothing up. The person's cancel stops it too.
              const retryStartedAt = performance.now();
              const retry = await client.messages.create(
                {
                  model,
                  max_tokens: agentConfig?.maxTokens ?? MAX_TOKENS,
                  system,
                  messages: withCacheMarks([
                    ...currentMessages,
                    { role: "assistant", content: assistantText },
                    { role: "user", content: first.retry },
                  ]),
                  ...(toolDefs.length > 0
                    ? { tools: toolDefs, tool_choice: { type: "none" as const } }
                    : {}),
                },
                { signal: abortSignal }
              );
              // The retry is part of this turn's cost. It was left out, so
              // the usage log (and every cost report built on it)
              // undercounted each turn that needed one (investigation,
              // 2026-09-28).
              addUsage(turnUsage, retry.usage);
              retryMs = Math.round(performance.now() - retryStartedAt);
              const retried = dropActuallyFromQuestions(textOf(retry.content).trim());
              // Only if it actually helped. A retry that returns
              // nothing, or no better than the first attempt, leaves
              // the first in place: a blank turn is worse than one
              // with a fault in it. "Better" is fewer faults, so a
              // retry that fixes two and keeps one still wins.
              // Counted into check_ms: the person waits for this one too.
              const secondStartedAt = performance.now();
              const second = await check(retried);
              checkMs += Math.round(performance.now() - secondStartedAt);
              if (retried.length > 0 && second.faults.length < first.faults.length) {
                assistantText = retried;
                kept = second;
              }
              if (retried.length === 0 || second.faults.length > 0) {
                console.error(
                  `[coach] ${checkedTurn} still breaking the rules after a retry (${conversationId})` +
                    `${retried.length === 0 ? " (empty retry)" : `: ${second.rules.join(", ")}`}`
                );
              }
            } catch (err) {
              console.error(
                `[coach] ${checkedTurn} retry failed, keeping the first attempt:`,
                err instanceof Error ? err.message : err
              );
            }
          }
          // Dashes out of a checked turn too, before it is sent.
          assistantText = stripEmDashes(assistantText);
          // Shown with a rule still broken: counted against every rule,
          // not only the ones this turn is sent back for, so the weekly
          // figures say which rule to send back next (Jason,
          // 2026-09-29). The attempt's own context is reused, so the
          // strength check's model call is not made again.
          const shown = checkVoice(assistantText, COUNTED, kept.ctx);
          if (shown.rules.length > 0) {
            void recordRuleBreak(supabase, {
              companyId: convo.company_id,
              profileId: session.profile.id,
              role: session.profile.role,
              conversationId,
              surface: SURFACE[checkedTurn],
              practiceId: practice?.id ?? null,
              rules: shown.rules,
            });
          }
          if (checkedTurn === "opener") {
            // Two requests that both passed the check at the top: the
            // one that saves first wins, and this one shows that opener
            // instead of saving a second.
            const raced = await firstAssistantMessage(supabase, conversationId);
            if (raced) {
              console.log(
                `[coach] opener for ${conversationId} already saved by a parallel request; sending that one`
              );
              savedOpener = raced;
              assistantText = raced.content;
            }
          }
          // Whatever it ended up being, send it now. This is the
          // first and only text the reader gets for this turn.
          if (howTo.taskKey && assistantText.length > 0 && !savedOpener) {
            assistantText = howToVideoBlock(howTo.taskKey) + assistantText;
          }
          show(assistantText);
        }

        // The video's block, at the top of a streamed reply as it was
        // shown (a checked turn added it above).
        if (!checkedTurn && howTo.taskKey && assistantText.length > 0) {
          assistantText = howToVideoBlock(howTo.taskKey) + assistantText;
        }

        // The reply is already on the person's screen. If saving it
        // fails it would be gone on reload with nothing said, so try
        // once more and then make the failure loud.
        const saveReply = () =>
          supabase
            .from("coaching_messages")
            .insert({
              conversation_id: conversationId,
              created_by: session.profile.id,
              role: "assistant",
              content: assistantText,
            })
            .select("*")
            .single<CoachingMessage>();
        let assistantRow: CoachingMessage | null = savedOpener;
        if (!savedOpener) {
          let saved = await saveReply();
          if (saved.error) saved = await saveReply();
          assistantRow = saved.data ?? null;
          if (saved.error || !saved.data) {
            console.error(`[coach] reply not saved for ${conversationId}:`, saved.error?.message ?? "no row");
            reportError("coach.reply_not_saved", saved.error ?? new Error("no row returned"), { conversationId });
          }
        }

        // Fire-and-forget usage log — dashboard-facing cost tracking.
        // Not awaited so a logging hiccup can never stall the client's
        // done event or leave the stream half-closed.
        void logCoachTokenUsage({
          conversationId,
          companyId: convo.company_id,
          purpose: "turn",
          model,
          usage: turnUsage,
        });

        // The shape of the turn, so the next "why was that slow"
        // is answered from data rather than by subtracting the
        // visible words from the billed tokens.
        //
        // visible_chars beside output_tokens is the ratio that
        // started this: tool arguments are output tokens somebody
        // pays for and waits for and never sees.
        // Measured here, written after `done` below: the numbers are
        // the turn's, and the line itself stays off the person's wait.
        const turnShape: TurnShape = {
          conversation_id: conversationId,
          company_id: convo.company_id,
          mode: convo.mode,
          practice: practice?.id ?? null,
          model,
          iterations,
          tool_calls: toolTally.length,
          tools: toolTally.map((t) => t.name),
          tool_input_bytes: toolTally.reduce((n, t) => n + t.inputBytes, 0),
          output_tokens: turnUsage.output_tokens,
          visible_chars: assistantText.length,
          // WHAT THIS IS FOR.
          //
          // The question on the table is whether to stop the model
          // thinking on the pass where it only decides which
          // lookup to run. That is nearly free if most turns look
          // something up, and a real cost to answer quality if
          // many turns answer straight away — because those answer
          // on the first pass, and the first pass is the one that
          // would lose its reasoning.
          //
          // answered_without_lookup is that split. It is the fact
          // the decision needs, and it cannot be read off the
          // code: it depends on what people ask.
          iteration_shape: iterationShape,
          answered_without_lookup: iterationShape[0]?.stop_reason !== "tool_use",
          // Setup before the model was asked; the wait until its first
          // text (held-back turns show it later, all at once); whether
          // a checked turn was sent back (2026-11-14).
          pre_stream_ms: preStreamMs,
          first_text_ms: firstTextAt === null ? null : Math.round(firstTextAt - startedAt),
          // What the person waited, which is the number that matters.
          first_shown_ms: firstShownAt === null ? null : Math.round(firstShownAt - startedAt),
          total_ms: Math.round(performance.now() - startedAt),
          retried,
          held_back: checkedTurn ?? null,
          check_ms: checkMs,
          retry_ms: retryMs,
          tool_ms: toolMs,
          turn_index: history.filter((m) => m.role === "user").length,
          origin: convo.origin ?? null,
          tool_pass_output_tokens: iterationShape
            .filter((i) => i.stop_reason === "tool_use")
            .reduce((n, i) => n + i.output_tokens, 0),
        };

        // Bump updated_at so the list view re-sorts.
        await supabase
          .from("coaching_conversations")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", conversationId);

        controller.enqueue(
          encodeEvent("done", {
            assistantMessageId: assistantRow?.id ?? null,
            usage: finalUsage,
          })
        );
        logTurnShape(turnShape);

        // Fire-and-forget title generation after the first exchange.
        // Passes the request signal so a client disconnect between
        // controller.close() and the title call landing kills the
        // Anthropic follow-up too — previously it would run to
        // completion on the server with dangling DB writes.
        if (isFirstExchange) {
          void generateTitleForConversation({
            client,
            model,
            // The exchange alone, without the context prefix: that
            // prefix carries Aimee's notes on earlier conversations,
            // and a name from them became a title ("Busy Excuses from
            // Dalton") in a chat that never used it (Jason, 2026-11-13).
            messages: buildMessages(history, ""),
            assistantText,
            conversationId,
            companyId: convo.company_id,
            currentUserId: session.profile.id,
            signal: abortSignal,
            supabase,
          });
        }

        controller.close();
      } catch (error) {
        // The raw text is for the log; the person reads a sentence.
        const message = rawTurnError(error);
        if (!abortSignal.aborted) reportError("coach.turn_failed", error, { conversationId });
        try {
          controller.enqueue(encodeEvent("error", { message: friendlyTurnError(error) }));
        } catch {
          // Controller may already be closed.
        }
        // The slowest turns are the ones people give up on, and they
        // used to leave no line at all.
        logTurnShape({
          conversation_id: conversationId,
          company_id: convo.company_id,
          mode: convo.mode,
          model,
          failed: abortSignal.aborted ? "aborted" : "error",
          error: abortSignal.aborted ? null : message.slice(0, 300),
          pre_stream_ms: preStreamMs,
          first_text_ms: firstTextAt === null ? null : Math.round(firstTextAt - startedAt),
          first_shown_ms: firstShownAt === null ? null : Math.round(firstShownAt - startedAt),
          total_ms: Math.round(performance.now() - startedAt),
          retried,
          held_back: checkedTurn ?? null,
          turn_index: history.filter((m) => m.role === "user").length,
          origin: convo.origin ?? null,
        });
        try {
          controller.close();
        } catch {
          // Ignore duplicate close.
        }
        // Bump updated_at so the list view still moves — helps the
        // admin find the failed thread again to retry.
        void supabase
          .from("coaching_conversations")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", conversationId);
      } finally {
        clearInterval(heartbeat);
      }
    },
  });

  return new Response(stream, {
    headers: { ...SSE_HEADERS, Connection: "keep-alive" },
  });
}

// ---- Helpers ----------------------------------------------------

// The attachments in a request, shape-checked. Their text was read by
// /api/coach/attachments; composeMessage caps each one and the count.
function parseAttachments(raw: unknown): Attachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (a): a is Attachment =>
        typeof a === "object" && a !== null && typeof (a as Attachment).name === "string" && typeof (a as Attachment).text === "string" && (a as Attachment).text.trim() !== ""
    )
    .slice(0, ATTACHMENT_MAX_FILES);
}






// After the first exchange completes, ask the model for a compact
// four-word label and write it to the conversation title. Non-blocking
// on the main response; failures are swallowed silently (the default
// date title is still perfectly usable).
//
// A one-line prompt rather than the agent's whole prompt (2026-10-15):
// labelling needs only the exchange, and resending the full prompt
// cost about 14,000 tokens a title. Thinking off, so the 64-token
// budget always leaves room for the label.


