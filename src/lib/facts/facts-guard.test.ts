import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// The facts layer's guard, the way rls:hazards guards policies.
//
// Follow-through was computed in 23 places with six formulas, and two
// pages showed a company 94% and 88% on the same day. Moving the
// callers onto lib/facts fixes today; this stops the next one. A file
// that imports the legacy keep-rate helpers from lib/utils, or divides
// kept_on_time by a total of its own, fails here and is pointed at
// lib/facts/commitments.ts.
//
// MIGRATING is the list still to move (phase 2b in
// docs/aimee-accuracy-plan.md). It may only shrink: a file leaves it
// when it moves onto the facts layer, and nothing is added to it.

const SRC = path.resolve(__dirname, "../..");

const MIGRATING = new Set([
  "lib/hq/derive.ts",
  "lib/hq/attention.ts",
  "lib/admin/dashboard-service.ts",
  "lib/maturity/scorers/execution.ts",
  "lib/process/load.ts",
]);

const ALLOWED = new Set([
  "lib/utils.ts",
  "lib/commitments/follow-through.ts",
  "lib/commitments/follow-through-rows.ts",
  "lib/facts/commitments.ts",
  // A different measure on purpose, not follow-through: who landed
  // every commitment due last week, on time or late (the honor roll).
  "lib/welcome/honor-roll.ts",
]);

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const LEGACY_IMPORT =
  /\b(computeRateFromCounts|summarizeKeepRate|computeFollowThroughRate|bucketKeepRates)\b/;
// Dividing by a kept count directly: `keptOnTime / resolved`,
// `s.kept_on_time / denom`, `(keptOnTime + keptLate) / resolved`,
// `onTime / total`, `kept / dueRows.length`. Only in code: string and
// JSX text are stripped first, so "kept / missed" in copy is fine.
const OWN_DIVISION =
  /\b(kept|keptOnTime|kept_on_time|onTime)(\s*\+\s*[\w.!]+)?\s*\)?\s*\/\s*(\(|[A-Za-z_][\w.!]*)/;

function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/`[^`]*`|"[^"\n]*"|'[^'\n]*'/g, '""')
    // JSX text between tags.
    .replace(/>[^<>{}]*</g, "><");
}

function offenders(): string[] {
  const found: string[] = [];
  for (const file of files(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join("/");
    if (ALLOWED.has(rel) || MIGRATING.has(rel)) continue;
    // Comments and copy may talk about the rule; only code is checked.
    const text = codeOnly(readFileSync(file, "utf8"));
    if (LEGACY_IMPORT.test(text) || OWN_DIVISION.test(text)) found.push(rel);
  }
  return found.sort();
}

describe("facts guard", () => {
  it("nothing outside lib/facts computes follow-through itself", () => {
    expect(
      offenders(),
      "Use followThrough / loadCommitmentFacts from lib/facts/commitments.ts"
    ).toEqual([]);
  });

  it("the matcher catches what it is meant to (planted)", () => {
    expect(LEGACY_IMPORT.test('import { bucketKeepRates } from "@/lib/utils";')).toBe(true);
    expect(OWN_DIVISION.test("const r = keptOnTime / resolved;")).toBe(true);
    expect(
      OWN_DIVISION.test("Math.round(((keptOnTime + keptLate) / resolved) * 100)")
    ).toBe(true);
    expect(OWN_DIVISION.test("return Math.round((s.kept_on_time / denom) * 100);")).toBe(true);
    expect(OWN_DIVISION.test("return total === 0 ? null : Math.round((onTime / total) * 100);")).toBe(true);
    expect(OWN_DIVISION.test("const kept = row.kept_on_time + row.kept_late;")).toBe(false);
    expect(codeOnly("<p>kept / missed</p>")).not.toMatch(OWN_DIVISION);
  });

  it("every file still on the migrating list really still needs to be", () => {
    // When a file moves to the facts layer, take it off the list.
    for (const rel of MIGRATING) {
      const text = codeOnly(readFileSync(path.join(SRC, rel), "utf8"));
      expect(
        LEGACY_IMPORT.test(text) || OWN_DIVISION.test(text),
        `${rel} no longer computes follow-through: remove it from MIGRATING`
      ).toBe(true);
    }
  });
});
