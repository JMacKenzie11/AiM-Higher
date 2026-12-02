import { describe, it, expect } from "vitest";
import { answerChecks, mergeReadings, partLevel, scoreRubric } from "./engine";
import { judgedChecks } from "./rubric";
import type { CheckInput, Observation, RubricFacts, TalkCounts } from "./types";
import { AGENDA_SECTIONS } from "./types";

function allYes(): Observation {
  const judged: Observation["judged"] = {};
  for (const c of judgedChecks()) judged[c.id] = { met: true, moment: "a moment from the meeting" };
  return {
    judged,
    checkinSharers: 4,
    headlineAreasSpoken: ["f1"],
    measures: { m1: { discussed: true, flagged: true } },
    goals: { p1: { namedWithStatus: true } },
    priorCommitments: { c1: { reviewed: true }, c2: { reviewed: true } },
    sections: Object.fromEntries(AGENDA_SECTIONS.map((s) => [s, true])) as Observation["sections"],
    topics: [{ title: "Late routes", outcome: "decided" }],
  };
}

const facts: RubricFacts = {
  goals: [{ id: "p1", title: "Grow the restaurant channel" }],
  priorCommitments: [
    { id: "c1", description: "Service the compressor", owner: "Sam", linkedToPriority: true },
    { id: "c2", description: "Send onboarding packs", owner: "Priya", linkedToPriority: false },
  ],
  newCommitments: [
    { description: "Trial the early load", hasOwner: true, dateNamed: true, linkedToPriority: true },
    { description: "Book overtime", hasOwner: true, dateNamed: true, linkedToPriority: false },
  ],
  measures: [{ id: "m1", name: "On-time delivery", updated: true, offTrack: true }],
  headlineAreas: [{ id: "f1", title: "Operations", sentAhead: false }],
  issuesRaised: 2,
};

const counts: TalkCounts = {
  speakers: [
    { name: "A", words: 300, turns: 20, share: 0.3 },
    { name: "B", words: 250, turns: 15, share: 0.25 },
    { name: "C", words: 250, turns: 15, share: 0.25 },
    { name: "D", words: 200, turns: 10, share: 0.2 },
  ],
  attendees: 4,
  engaged: 4,
  topShare: 0.3,
};

function score(obs: Observation, f: RubricFacts = facts, c: TalkCounts = counts) {
  const input: CheckInput = { obs, facts: f, counts: c };
  return scoreRubric(mergeReadings([answerChecks(input)]));
}

const no = { met: false, moment: null };

describe("scoreRubric", () => {
  it("gives every part a 5 when every check is met: 30 of 30, so 10.0", () => {
    const s = score(allYes());
    expect(s.parts.map((p) => p.level)).toEqual([5, 5, 5, 5, 5, 5]);
    expect(s.total).toBe(30);
    expect(s.outOf).toBe(30);
    expect(s.outOfTen).toBe("10.0");
    expect(s.value).toBe(10);
  });

  it("gives a level for each check met, in any order", () => {
    const obs = allYes();
    // The first check of Connection open, the rest met: version 1 held
    // this part at 1.
    obs.judged.checkin_real = no;
    const s = score(obs);
    expect(s.parts[0].level).toBe(4);
    expect(s.total).toBe(29);
    expect(s.outOfTen).toBe("9.7");
  });

  it("rounds the score out of 10 to one decimal", () => {
    const obs = allYes();
    obs.judged.checkin_real = no;
    obs.judged.wins_celebrated = no;
    obs.judged.thanked_by_name = no;
    obs.judged.issue_to_commitment = no;
    obs.judged.close_confirmed = no;
    // 25 of 30.
    expect(score(obs).outOfTen).toBe("8.3");
  });

  it("names every open check as a step to take", () => {
    const obs = allYes();
    obs.judged.checkin_real = no;
    obs.judged.thanked_by_name = no;
    const part = score(obs).parts[0];
    expect(part.better.map((b) => b.id)).toEqual(["checkin_real", "thanked_by_name"]);
    expect(part.wins.map((w) => w.id)).toEqual(["checkin_most", "wins_celebrated"]);
  });

  it("counts more than half as most", () => {
    const f = {
      ...facts,
      goals: [
        { id: "p1", title: "One" },
        { id: "p2", title: "Two" },
        { id: "p3", title: "Three" },
      ],
    };
    const obs = allYes();
    obs.goals = { p1: { namedWithStatus: true }, p2: { namedWithStatus: true } };
    expect(score(obs, f).parts[2].wins.map((w) => w.text)).toContain(
      "Most goals were named with where they stand (2 of 3)"
    );
    obs.goals = { p1: { namedWithStatus: true } };
    expect(score(obs, f).parts[2].better[0].text).toBe("Name each goal and say where it stands (1 of 3 this week).");
  });

  it("asks for most of each kind of last week's commitments, priority and other", () => {
    const f = {
      ...facts,
      priorCommitments: [
        { id: "c1", description: "a", owner: null, linkedToPriority: true },
        { id: "c3", description: "b", owner: null, linkedToPriority: true },
        { id: "c2", description: "c", owner: null, linkedToPriority: false },
      ],
    };
    const obs = allYes();
    obs.priorCommitments = { c1: { reviewed: true }, c2: { reviewed: true } };
    const part = score(obs, f).parts[2];
    expect(part.level).toBe(4);
    expect(part.better[0].text).toBe(
      "Review last week's commitments as done or not done, the priority ones first (priority 1 of 2, other 1 of 1 this week)."
    );
  });

  it("passes a check that does not apply, and shows it nowhere", () => {
    const f = { ...facts, measures: [{ id: "m1", name: "On-time delivery", updated: true, offTrack: false }] };
    const part = score(allYes(), f).parts[1];
    expect(part.level).toBe(5);
    expect([...part.wins, ...part.better].map((r) => r.id)).not.toContain("off_track_flagged");
  });

  it("falls back to the judged question when the company keeps no scorecard", () => {
    const obs = allYes();
    obs.judged.off_track_flagged_said = no;
    expect(score(obs, { ...facts, measures: null }).parts[1].level).toBe(4);
  });

  it("needs headlines kept short as well as heard", () => {
    const obs = allYes();
    obs.judged.headlines_short = no;
    expect(score(obs).parts[1].better.map((b) => b.id)).toEqual(["headlines_most_areas"]);
    expect(score(obs).parts[1].better[0].text).toBe(
      "Keep headlines short, and hear from each area, asking anyone away to send theirs ahead (1 of 1 areas heard; an update ran long)."
    );
  });

  it("never shows a supporting check", () => {
    const shown = score(allYes()).parts.flatMap((p) => [...p.wins, ...p.better]).map((r) => r.id);
    expect(shown).not.toContain("headlines_short");
    expect(shown).not.toContain("headlines_most_said");
    expect(shown).not.toContain("off_track_flagged_said");
  });

  it("takes a level off Flow when one voice holds more than 65% of the talk", () => {
    const c = { ...counts, topShare: 0.7 };
    expect(score(allYes(), facts, c).parts[5].level).toBe(4);
  });
});

describe("mergeReadings", () => {
  const input = (obs: Observation): CheckInput => ({ obs, facts, counts });

  it("takes the majority of three readings, and records the split", () => {
    const one = allYes();
    one.judged.on_agenda = no;
    const results = mergeReadings([answerChecks(input(allYes())), answerChecks(input(one)), answerChecks(input(allYes()))]);
    const r = results.find((x) => x.id === "on_agenda")!;
    expect(r).toMatchObject({ met: true, agreed: 2, runs: 3 });
    expect(scoreRubric(results).split).toEqual(["on_agenda"]);
  });

  it("does not count a tie as met", () => {
    const one = allYes();
    one.judged.on_agenda = no;
    const results = mergeReadings([answerChecks(input(allYes())), answerChecks(input(one))]);
    expect(results.find((x) => x.id === "on_agenda")!.met).toBe(false);
  });
});

describe("partLevel", () => {
  it("is 1 plus the checks met", () => {
    const base = { part: "connection" as const, source: "judge" as const, na: false, text: "", moment: null, agreed: 1, runs: 1 };
    expect(partLevel([{ ...base, id: "a", met: false }, { ...base, id: "b", met: true }])).toBe(2);
    expect(partLevel([])).toBe(1);
  });
});
