import { describe, it, expect } from "vitest";
import { correctPageSummary } from "./correct-summary";

const summary = {
  overview: "A steady meeting. Marcus owns the late routes.",
  sections: [
    { part: "checkin", points: ["All six shared."], noticed: "" },
    { part: "issues", points: ["Late routes go to a 5:30am load."], noticed: "A clean close." },
  ],
  decisions: ["Trial a 5:30am load on Monday."],
  extra_key: { kept: true },
};

describe("correctPageSummary", () => {
  it("replaces words that appear exactly once, and keeps everything else", () => {
    const r = correctPageSummary(summary, "Marcus owns", "Priya owns");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.overview).toBe("A steady meeting. Priya owns the late routes.");
    expect(r.summary.extra_key).toEqual({ kept: true });
    expect(r.summary.sections).toEqual(summary.sections);
  });

  it("refuses words found twice, so it never guesses which one was meant", () => {
    expect(correctPageSummary(summary, "5:30am load", "6am load")).toEqual({ ok: false, reason: "ambiguous" });
  });

  it("refuses words that are not there, empty words, and a missing summary", () => {
    expect(correctPageSummary(summary, "Jo owns", "x")).toEqual({ ok: false, reason: "not_found" });
    expect(correctPageSummary(summary, "  ", "x")).toEqual({ ok: false, reason: "empty" });
    expect(correctPageSummary(null, "a", "b")).toEqual({ ok: false, reason: "no_summary" });
  });

  it("never treats a section's part as wording", () => {
    expect(correctPageSummary(summary, "checkin", "headlines")).toEqual({ ok: false, reason: "not_found" });
  });

  it("puts the replacement in literally, $ signs included", () => {
    const r = correctPageSummary(summary, "All six shared.", "All six shared $& more.");
    expect(r.ok && (r.summary.sections as Array<{ points: string[] }>)[0].points[0]).toBe("All six shared $& more.");
  });
});
