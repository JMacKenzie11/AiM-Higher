// SOAR-In's phases: Jackie Stavros' 5-I cycle (Jason, 2026-11-29: Inquire,
// not Identity). Initiate is the only one built; the rest show as coming.
// No imports, so client components can use it.

export const WORKSHOP_PHASES = [
  { key: "initiate", label: "Initiate", ready: true },
  { key: "inquire", label: "Inquire", ready: false },
  { key: "imagine", label: "Imagine", ready: false },
  { key: "innovate", label: "Innovate", ready: false },
  { key: "implement", label: "Implement", ready: false },
] as const;

export type WorkshopPhase = (typeof WORKSHOP_PHASES)[number]["key"];

export function isWorkshopPhase(v: unknown): v is WorkshopPhase {
  return WORKSHOP_PHASES.some((p) => p.key === v);
}

// Initiate's brief: Jeff's AiMS Strategic Planning Design Brief.
export type InitiateBrief = {
  why: string;
  what: string;
  affirmativeTask: string;
  who: string;
  context: string;
};

export type StoredBrief = InitiateBrief & { confirmedAt: string; confirmedBy: string | null };

// The agent writes the brief as a fenced `workshop_brief` block:
//
//   WHY: ...
//   WHAT: ...
//   AFFIRMATIVE TASK: ...
//   WHO: ...
//   IMPORTANT CONTEXT: ...
//
// Each label starts a line; its text runs until the next label. Missing
// WHY, WHAT, AFFIRMATIVE TASK or WHO means it is not a brief yet.
const LABELS: Array<[keyof InitiateBrief, RegExp]> = [
  ["why", /^\s*\**\s*WHY\s*\**\s*:?\s*\**/i],
  ["what", /^\s*\**\s*WHAT\s*\**\s*:?\s*\**/i],
  ["affirmativeTask", /^\s*\**\s*AFFIRMATIVE\s+TASK\s*\**\s*:?\s*\**/i],
  ["who", /^\s*\**\s*WHO\s*\**\s*:?\s*\**/i],
  ["context", /^\s*\**\s*IMPORTANT\s+CONTEXT\s*\**\s*:?\s*\**/i],
];

export function parseInitiateBrief(raw: string): InitiateBrief | null {
  const out: InitiateBrief = { why: "", what: "", affirmativeTask: "", who: "", context: "" };
  let current: keyof InitiateBrief | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const hit = LABELS.find(([, re]) => re.test(line));
    if (hit) {
      current = hit[0];
      const rest = line.replace(hit[1], "").trim();
      if (rest) out[current] = out[current] ? `${out[current]}\n${rest}` : rest;
      continue;
    }
    if (current && line.trim()) out[current] = out[current] ? `${out[current]}\n${line.trim()}` : line.trim();
  }
  if (!out.why || !out.what || !out.affirmativeTask || !out.who) return null;
  return out;
}

// The brief block inside a saved assistant message, if it has one.
export function briefInMessage(content: string): InitiateBrief | null {
  const m = /```workshop_brief\s*\n([\s\S]*?)```/.exec(content);
  return m ? parseInitiateBrief(m[1]) : null;
}
