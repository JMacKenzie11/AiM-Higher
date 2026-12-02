import type {
  CheckAnswer,
  CheckInput,
  CheckResult,
  PartScore,
  RubricScore,
} from "./types";
import { RUBRIC, RUBRIC_VERSION, SUPPORTING_CHECKS } from "./rubric";

// FROM CHECKS TO A SCORE. Pure arithmetic: no model, no judgement.
//
// A part starts at level 1 and gains one level for each of its checks
// met, in any order (rubric version 2, 2026-12-02). Four checks, so the
// top is 5. A check that does not apply to this meeting counts as met,
// so a team is never held down by something it had no chance to do.
// Version 1 gated each level on every check below it, and one open
// check held a part down whatever was met above it.
//
// The total is the parts' levels added up, out of five per part (30
// for six parts), and the score out of 10 is total / outOf * 10,
// rounded to one decimal: 25 of 30 is "8.3".

// One reading of the meeting, every check answered.
export function answerChecks(input: CheckInput): Record<string, CheckAnswer & { moment: string | null }> {
  const out: Record<string, CheckAnswer & { moment: string | null }> = {};
  for (const part of RUBRIC) {
    for (const check of part.checks) {
      if (check.kind === "derived") {
        out[check.id] = { ...check.answer(input), moment: null };
      } else {
        const j = input.obs.judged[check.id];
        out[check.id] = { met: j?.met === true, moment: j?.moment ?? null };
      }
    }
  }
  return out;
}

// SEVERAL READINGS, ONE ANSWER PER CHECK. Each check takes the answer
// most readings gave; a tie is not met, because a check that only
// half the readings could support is not yet shown to have happened.
// The count of readings that agreed is kept, so the eval can find the
// questions the model answers unevenly.
export function mergeReadings(
  readings: Array<Record<string, CheckAnswer & { moment: string | null }>>
): CheckResult[] {
  const runs = readings.length;
  const results: CheckResult[] = [];
  for (const part of RUBRIC) {
    for (const check of part.checks) {
      const answers = readings.map((r) => r[check.id]).filter(Boolean);
      const yes = answers.filter((a) => a.met).length;
      const met = runs > 0 && yes * 2 > runs;
      // The detail and moment come from a reading that gave the
      // winning answer, so a "not met" never carries a met reading's
      // "5 of 5".
      const pick = answers.find((a) => a.met === met) ?? answers[0];
      const na = answers.length > 0 && answers.every((a) => a.na === true);
      const text = (met ? check.well : check.better).replace("{detail}", pick?.detail ?? "");
      results.push({
        id: check.id,
        part: part.key,
        source: check.source,
        met,
        na,
        text: tidy(text),
        moment: met ? (pick?.moment ?? null) : null,
        agreed: met ? yes : runs - yes,
        runs,
      });
    }
  }
  return results;
}

// "({detail})" with no detail leaves "()" behind.
function tidy(text: string): string {
  return text.replace(/\s*\(\s*\)/g, "").replace(/\(\s*this week\)/g, "").replace(/\s{2,}/g, " ").trim();
}

export function partLevel(results: CheckResult[]): number {
  return 1 + results.filter((r) => r.met).length;
}

// Tenths, from integers: 25 of 30 is 83 tenths, never 8.33333.
function tenthsOf(total: number, outOf: number): number {
  return Math.round((total * 100) / outOf);
}

export function scoreRubric(results: CheckResult[]): RubricScore {
  const parts: PartScore[] = RUBRIC.map((part) => {
    const own = results.filter((r) => r.part === part.key);
    // A supporting check feeds a derived check and is scored only
    // through it. Counting it too would count it twice.
    const scored = own.filter((r) => !SUPPORTING_CHECKS.has(r.id));
    const shown = scored.filter((r) => !r.na);
    // What would take it higher: every open check. Each one is a level,
    // and there are at most four.
    return {
      key: part.key,
      name: part.name,
      level: partLevel(scored),
      wins: shown.filter((r) => r.met),
      better: shown.filter((r) => !r.met),
    };
  });
  const total = parts.reduce((sum, p) => sum + p.level, 0);
  const outOf = parts.length * 5;
  const tenths = tenthsOf(total, outOf);
  return {
    rubricVersion: RUBRIC_VERSION,
    parts,
    total,
    outOf,
    outOfTen: `${Math.floor(tenths / 10)}.${tenths % 10}`,
    value: tenths / 10,
    split: results.filter((r) => r.runs > 1 && r.agreed < r.runs).map((r) => r.id),
  };
}
