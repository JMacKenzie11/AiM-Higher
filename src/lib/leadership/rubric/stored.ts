import type { RubricRun } from "./score-meeting";
import type { CheckSource, PartKey } from "./types";
import { isUnknownSpeaker } from "./turns";

// THE RUBRIC SCORE AS STORED, on meeting_analyses.facilitation_review_json
// under `rubric`. Everything the meeting page shows, plus every check's
// answer, so a later change to how checks make levels can re-score a
// meeting without asking the model again.
export type StoredCheck = {
  id: string;
  // Version 1 only: the level the check belonged to.
  level?: number;
  source: CheckSource;
  met: boolean;
  na: boolean;
  text: string;
  moment: string | null;
  agreed: number;
  runs: number;
};

export type StoredRubric = {
  version: number;
  total: number; // version 2: 6 to 30; version 1: 10 to 50
  // What the total is out of: five per part. Absent on version 1 rows,
  // which were out of 50 (storedOutOf).
  outOf?: number;
  outOfTen: string; // "8.3"
  value: number; // 8.3, as a number
  parts: Array<{
    // A version 2 PartKey, or one of version 1's ten keys on an older row.
    key: PartKey | string;
    name: string;
    level: number;
    wins: StoredCheck[];
    better: StoredCheck[];
  }>;
  checks: Array<StoredCheck & { part: PartKey }>;
  talk: {
    attendees: number;
    engaged: number;
    topShare: number;
    // Each identified person's share of the words spoken, largest first.
    speakers?: Array<{ name: string; share: number }>;
  };
  readings: number;
};

function check(r: StoredCheck): StoredCheck {
  return {
    id: r.id,
    source: r.source,
    met: r.met,
    na: r.na,
    text: r.text,
    moment: r.moment,
    agreed: r.agreed,
    runs: r.runs,
  };
}

export function toStoredRubric(run: RubricRun): StoredRubric {
  return {
    version: run.score.rubricVersion,
    total: run.score.total,
    outOf: run.score.outOf,
    outOfTen: run.score.outOfTen,
    value: run.score.value,
    parts: run.score.parts.map((p) => ({
      key: p.key,
      name: p.name,
      level: p.level,
      wins: p.wins.map(check),
      better: p.better.map(check),
    })),
    checks: run.results.map((r) => ({ ...check(r), part: r.part })),
    talk: {
      attendees: run.counts.attendees,
      engaged: run.counts.engaged,
      topShare: Math.round(run.counts.topShare * 100) / 100,
      speakers: run.counts.speakers
        .filter((sp) => !isUnknownSpeaker(sp.name) && sp.share >= 0.01)
        .map((sp) => ({ name: sp.name, share: Math.round(sp.share * 100) / 100 })),
    },
    readings: run.readings,
  };
}

// A stored rubric, read defensively: the column is JSON and older rows
// have none.
export function readStoredRubric(raw: unknown): StoredRubric | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<StoredRubric>;
  if (typeof r.total !== "number" || !Array.isArray(r.parts) || r.parts.length === 0) return null;
  return r as StoredRubric;
}

// What a stored total is out of. Version 1 rows did not say: ten parts,
// so 50.
export function storedOutOf(r: Pick<StoredRubric, "outOf" | "parts">): number {
  return r.outOf ?? r.parts.length * 5;
}
