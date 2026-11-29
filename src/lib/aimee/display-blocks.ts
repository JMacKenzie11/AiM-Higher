// TWO SMALL BLOCKS AIMEE MAY ADD TO A REPLY (Jason, 2026-11-29).
//
// ```quick_replies   up to three short answers to her question, one a
//                    line, shown as buttons under the reply. A tap
//                    sends that text as the person's next message.
// ```records         the records the reply talks about, one a line as
//                    "name | status", shown as a small card with the
//                    status in a coloured pill.
//
// No imports: the cards (client components) parse with this.

export const QUICK_REPLIES_TAG = "quick_replies";
export const RECORDS_TAG = "records";

export const QUICK_REPLIES_MAX = 3;
export const QUICK_REPLY_MAX_CHARS = 60;
export const RECORDS_MAX = 6;

function lines(raw: string): string[] {
  return raw
    .split("\n")
    // A list marker or quotes the model put round a line are not part
    // of what the person would say.
    .map((l) => l.trim().replace(/^[-*•]\s+/, "").replace(/^"(.*)"$/, "$1").trim())
    .filter(Boolean);
}

export function parseQuickReplies(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines(raw)) {
    if (l.length > QUICK_REPLY_MAX_CHARS) continue;
    const k = l.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
    if (out.length === QUICK_REPLIES_MAX) break;
  }
  return out;
}

export type RecordTone = "behind" | "good" | "neutral";
export type RecordLine = { name: string; status: string; tone: RecordTone };

const BEHIND = /\b(late|overdue|behind|under|below|missed|off track|at risk|stuck|slipped)\b/i;
const GOOD = /\b(done|complete|completed|on track|met|ahead|above|hit|closed|solved)\b/i;

export function toneOf(status: string): RecordTone {
  if (BEHIND.test(status)) return "behind";
  if (GOOD.test(status)) return "good";
  return "neutral";
}

export function parseRecords(raw: string): RecordLine[] {
  const out: RecordLine[] = [];
  for (const l of lines(raw)) {
    const bar = l.indexOf("|");
    if (bar === -1) continue;
    const name = l.slice(0, bar).trim();
    const status = l.slice(bar + 1).trim();
    if (!name || !status) continue;
    out.push({ name, status, tone: toneOf(status) });
    if (out.length === RECORDS_MAX) break;
  }
  return out;
}

// What Aimee is told, after the results of her first lookup on a turn
// (app/api/coach/route.ts). Every conversation: plain Aimee, the panel
// and every agent. Never in the system prompt (measured worse there).
export const DISPLAY_BLOCKS_NOTE = `The chat shows two small blocks as cards. Use each only when it fits, and at most one of each in a reply.

When your question has a few likely answers from this conversation or a lookup, end the reply with up to three of them, written the way the person would say them, in a quick_replies block, one a line:
\`\`\`quick_replies
<a likely answer>
<another>
\`\`\`
Leave it out when you ask how they feel or what they think, or when the answer needs their own words.

When a reply talks about two or more commitments, issues, priorities or measures from a lookup, list them in a records block straight after the sentence that mentions them, one a line as the name, a bar, then its status copied from the lookup:
\`\`\`records
<name> | <status>
\`\`\``;
