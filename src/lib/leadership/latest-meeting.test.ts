import { describe, expect, it } from "vitest";
import { pickLatest, trendFrom, TREND_LENGTH } from "./latest-meeting";

describe("pickLatest", () => {
  it("takes the newest complete meeting and skips pending or failed ones", () => {
    const rows = [
      { id: "a", status: "pending" },
      { id: "b", status: "failed" },
      { id: "c", status: "complete" },
      { id: "d", status: "complete" },
    ];
    const { latest, recent } = pickLatest(rows);
    expect(latest?.id).toBe("c");
    expect(recent.map((r) => r.id)).toEqual(["c", "d"]);
  });

  it("has nothing when no meeting is complete", () => {
    expect(pickLatest([{ id: "a", status: "analyzing" }]).latest).toBeNull();
    expect(pickLatest([]).latest).toBeNull();
  });

  it("keeps at most six for the trend", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ id: String(i), status: "complete" }));
    expect(pickLatest(rows).recent).toHaveLength(TREND_LENGTH);
  });
});

describe("trendFrom", () => {
  it("runs oldest first and leaves out meetings with no rubric score", () => {
    const trend = trendFrom([
      { value: 6.4, createdAt: "2026-11-24" },
      { value: null, createdAt: "2026-11-17" },
      { value: 5.8, createdAt: "2026-11-10" },
    ]);
    expect(trend).toEqual([
      { value: 5.8, createdAt: "2026-11-10" },
      { value: 6.4, createdAt: "2026-11-24" },
    ]);
  });
});
