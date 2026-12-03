// CORRECTING A MEETING'S SUMMARY (Jason, 2026-12-03, 0338).
//
// One change at a time: the exact words to find, and what replaces
// them. The words must appear exactly once across the whole summary,
// so a correction can never land somewhere the person didn't mean.
// Works on the stored JSON as it is, so keys this file doesn't know
// about are kept.

export type CorrectionResult =
  | { ok: true; summary: Record<string, unknown> }
  | { ok: false; reason: "no_summary" | "empty" | "not_found" | "ambiguous" | "too_long" };

export const MAX_FIND = 500;
export const MAX_REPLACE = 1000;

// Keys whose strings are not wording: the agenda part a section is.
const NOT_WORDING = new Set(["part"]);

function count(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

function walk(v: unknown, fn: (s: string) => string, key?: string): unknown {
  if (typeof v === "string") return key && NOT_WORDING.has(key) ? v : fn(v);
  if (Array.isArray(v)) return v.map((x) => walk(x, fn));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, fn, k);
    return out;
  }
  return v;
}

export function correctPageSummary(raw: unknown, find: string, replace: string): CorrectionResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "no_summary" };
  if (!find.trim()) return { ok: false, reason: "empty" };
  if (find.length > MAX_FIND || replace.length > MAX_REPLACE) return { ok: false, reason: "too_long" };
  let seen = 0;
  walk(raw, (s) => {
    seen += count(s, find);
    return s;
  });
  if (seen === 0) return { ok: false, reason: "not_found" };
  if (seen > 1) return { ok: false, reason: "ambiguous" };
  const summary = walk(raw, (s) => (s.includes(find) ? s.replace(find, () => replace) : s)) as Record<string, unknown>;
  return { ok: true, summary };
}
