import { describe, expect, it } from "vitest";

describe("withWeekday", () => {
  it("names the day, so the model never works it out", async () => {
    const { withWeekday } = await import("./dates");
    expect(withWeekday("2026-12-07")).toBe("Monday 2026-12-07");
    expect(withWeekday("2026-12-13")).toBe("Sunday 2026-12-13");
    expect(withWeekday("2028-02-29")).toBe("Tuesday 2028-02-29");
    expect(withWeekday("not a date")).toBe("not a date");
  });
});
