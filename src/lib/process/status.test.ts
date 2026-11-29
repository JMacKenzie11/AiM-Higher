import { describe, expect, it } from "vitest";
import { processStatus, type ProcessFacts } from "./status";

const base: ProcessFacts = { people: 12, functions: 5, meetingsLast8Weeks: 8, keptPct: 82, focusAreas: 0, goals: 0, quartersClosed: 0 };

describe("processStatus", () => {
  it("puts a company with a team and a weekly rhythm but no plan on step 3", () => {
    const s = processStatus(base);
    expect(s.current).toBe(3);
    expect(s.team.state).toBe("done");
    expect(s.muscle.state).toBe("done");
    expect(s.plan.state).toBe("now");
    expect(s.rhythms.state).toBe("next");
  });

  it("starts a brand new company on step 1", () => {
    const s = processStatus({ people: 1, functions: 0, meetingsLast8Weeks: 0, keptPct: null, focusAreas: 0, goals: 0, quartersClosed: 0 });
    expect(s.current).toBe(1);
    expect(s.team.state).toBe("now");
    expect(s.muscle.state).toBe("next");
    expect(s.team.detail).toBe("1 person in. No functional chart yet.");
  });

  it("shows a later step's progress as Underway, wherever the company started", () => {
    const s = processStatus({ ...base, meetingsLast8Weeks: 3, keptPct: 60, focusAreas: 2, goals: 4 });
    expect(s.current).toBe(2);
    expect(s.muscle.state).toBe("now");
    expect(s.plan.state).toBe("done");
  });

  it("lands on the rhythms once the first three are done, and never marks them done", () => {
    const s = processStatus({ ...base, focusAreas: 2, goals: 5, quartersClosed: 3 });
    expect(s.current).toBe(4);
    expect(s.rhythms.state).toBe("now");
    expect(s.rhythms.detail).toBe("3 quarters planned and closed.");
  });

  it("says what is missing in plain words", () => {
    const s = processStatus({ ...base, meetingsLast8Weeks: 0, keptPct: null });
    expect(s.muscle.detail).toBe("No weekly meetings summarized in the last 8 weeks.");
  });
});
