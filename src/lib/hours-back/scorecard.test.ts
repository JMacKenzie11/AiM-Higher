import { describe, expect, it } from "vitest";
import { TASKS, defaultAnswers, fixFor, normaliseAnswers, totals, CUSTOM_FIX } from "./scorecard";

describe("hours back scorecard", () => {
  it("starts with the example answers adding to 17.5 hours", () => {
    expect(totals(defaultAnswers()).hours).toBe(17.5);
  });

  it("has Preparing estimates and quotes, and nothing else about writing quotes", () => {
    const names = TASKS.map((t) => t.name);
    expect(names).toContain("Preparing estimates and quotes");
    expect(names.filter((n) => /quote|estimate/i.test(n))).toEqual(["Preparing estimates and quotes", "Following up on quotes"]);
  });

  it("ranks the three biggest ticked tasks and works out the estimate", () => {
    const t = totals(defaultAnswers());
    expect(t.top.map((x) => x.key)).toEqual(["inbox", "estimates", "reports"]);
    expect(t.topHours).toBe(11);
    expect(t.hoursBack).toBeCloseTo(7.7);
    expect(t.yearlyCost).toBe(17.5 * 50 * 50);
  });

  it("never trusts the page: clamps, rounds, drops junk, keeps known names", () => {
    const a = normaliseAnswers({
      tasks: [
        { key: "inbox", name: "Renamed by the page", hours: 99, on: true },
        { key: "inbox", name: "duplicate", hours: 1, on: true },
        { key: "custom_x", name: "  Updating the job board  ", hours: 1.3, on: true },
        { key: "custom_y", name: "", hours: 1, on: true },
        { key: "custom_z", name: "Nan", hours: "lots", on: true },
        "junk",
      ],
      rate: 5000,
      own: ["coaching", "not-a-key", "coaching"],
    });
    expect(a.tasks).toEqual([
      { key: "inbox", name: "Sorting and answering your inbox", hours: 40, on: true },
      { key: "custom_x", name: "Updating the job board", hours: 1.5, on: true, custom: true },
    ]);
    expect(a.rate).toBe(1000);
    expect(a.own).toEqual(["coaching"]);
  });

  it("gives an added task the custom fix", () => {
    expect(fixFor({ key: "custom_a", name: "x", hours: 1, on: true, custom: true })).toBe(CUSTOM_FIX);
  });

  it("promises nothing the landing page does not", () => {
    const copy = TASKS.map((t) => t.fix).join(" ") + CUSTOM_FIX;
    expect(copy).not.toMatch(/week \d|guarantee|free/i);
  });
});
