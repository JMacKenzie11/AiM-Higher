import type Anthropic from "@anthropic-ai/sdk";
import type { CoachingMessage } from "@/lib/coach/service";
import { splitHowToVideos } from "@/lib/how-to/videos";

export function buildMessages(
  history: ReadonlyArray<Pick<CoachingMessage, "role" | "content">>,
  contextPrefix: string
): Anthropic.MessageParam[] {
  // The dynamic <company_context>/<person_context>/<coaching_context>
  // block is prepended to the LATEST user message only. Prepending
  // context to a stable earlier turn would keep growing the token
  // count without any benefit, and would blow the prompt cache too.
  // A request must end on the person's turn: one ending on Aimee's
  // own reply is a prefill, which the API refuses. That reached it on a
  // retry whose reply had already been saved (2026-12-07).
  let end = history.length;
  while (end > 0 && history[end - 1].role === "assistant") end--;
  history = history.slice(0, end);
  const messages: Anthropic.MessageParam[] = [];
  history.forEach((m, idx) => {
    const isLast = idx === history.length - 1;
    if (m.role === "user" && isLast) {
      messages.push({
        role: "user",
        content: `${contextPrefix}${m.content}`,
      });
    } else if (m.role === "assistant") {
      // The how-to video card is the app's, not hers: she never sees
      // its block, so she never writes one (lib/how-to/videos.ts).
      messages.push({ role: m.role, content: splitHowToVideos(m.content).text || m.content });
    } else {
      messages.push({ role: m.role, content: m.content });
    }
  });
  return messages;
}

// CACHE MARKS ON THE CONVERSATION (2026-11-14). The system prompt was
// the only cached part, so every tool pass and every retry sent the
// whole history again at full price, and so did the next message.
// Two marks, with the system prompt's that is three of the four the
// API allows:
//   - the end of what is being sent, so the next tool pass or the
//     retry reads all of it from the cache;
//   - the reply before the person's latest message, the last point
//     the next message will send unchanged (the latest message loses
//     its context prefix next time), so a reply within five minutes
//     reads the conversation so far from the cache.
// The marks go on copies; what is saved and passed on is untouched.
export function withCacheMarks(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const out = messages.slice();
  const mark = (i: number) => {
    const m = out[i];
    if (!m) return;
    const blocks: Anthropic.ContentBlockParam[] =
      typeof m.content === "string"
        ? [{ type: "text", text: m.content }]
        : (m.content as Anthropic.ContentBlockParam[]).slice();
    const last = blocks[blocks.length - 1];
    if (!last || (last.type === "text" && last.text.length === 0)) return;
    // Thinking blocks cannot carry a mark; the end of a message never is one.
    if (last.type === "thinking" || last.type === "redacted_thinking") return;
    blocks[blocks.length - 1] = { ...last, cache_control: { type: "ephemeral" } } as Anthropic.ContentBlockParam;
    out[i] = { ...m, content: blocks };
  };
  mark(out.length - 1);
  let latestUser = -1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === "user" && typeof messages[i].content === "string") {
      latestUser = i;
      break;
    }
  }
  if (latestUser > 0 && latestUser - 1 !== out.length - 1) mark(latestUser - 1);
  return out;
}

// TEXT FROM ONE PASS AFTER ANOTHER'S (2026-12-07, Grokbot round 4).
// When Aimee writes, looks something up, then writes again, the two
// pieces were joined as they came: "Let me check.Here is what I found".
// A paragraph break goes between them, unless the first already ends,
// or the second already starts, with space. Nothing before the first.
export function passSeparator(before: string, next: string): string {
  if (before.trim() === "" || next === "") return "";
  if (/\s$/.test(before) || /^\s/.test(next)) return "";
  return "\n\n";
}

// THE SYSTEM PROMPT IN TWO CACHED PARTS (phase 1c, 2026-12-07). One
// block mixed the shared instructions with what varies by person and
// page (the help index for their role, AI apps, session offers, the
// panel note), so the cache missed on the first pass of every new
// conversation. The shared base is its own block with its own mark, so
// anyone's first pass reads it from the cache; the tail gets the second
// mark. With the two conversation marks that is the API's four.
export function systemBlocks(base: string, tail: string): Anthropic.TextBlockParam[] {
  const rest = tail.replace(/^\s+/, "");
  if (rest === "") return [{ type: "text", text: base, cache_control: { type: "ephemeral" } }];
  return [
    { type: "text", text: base, cache_control: { type: "ephemeral" } },
    { type: "text", text: rest, cache_control: { type: "ephemeral" } },
  ];
}
