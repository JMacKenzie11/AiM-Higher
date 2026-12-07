import { describe, expect, it } from "vitest";
import { EXAMPLE_QUESTIONS, exampleQuestion } from "./example-questions";

describe("exampleQuestion", () => {
  it("walks the list and wraps, for any whole number", () => {
    const n = EXAMPLE_QUESTIONS.length;
    expect(exampleQuestion(0)).toBe(EXAMPLE_QUESTIONS[0]);
    expect(exampleQuestion(n)).toBe(EXAMPLE_QUESTIONS[0]);
    expect(exampleQuestion(n + 2)).toBe(EXAMPLE_QUESTIONS[2]);
    expect(exampleQuestion(-1)).toBe(EXAMPLE_QUESTIONS[n - 1]);
  });
  it("keeps every example short enough for the bubble, and without a dash", () => {
    for (const q of EXAMPLE_QUESTIONS) {
      expect(q.length).toBeLessThanOrEqual(60);
      expect(q).not.toMatch(/[—–]/);
    }
  });
});
