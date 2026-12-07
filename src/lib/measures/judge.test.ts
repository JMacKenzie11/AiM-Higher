import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/instances/current", () => ({ getCurrentInstanceConfig: vi.fn() }));

import { judgeValue, judgeWeek } from "./judge";
import type { TargetHistoryRow } from "./target-history";
import { weekHit } from "@/lib/mcp/reads";

// Direction belongs to the measure (docs/aimee-accuracy-plan.md, P0-3).
//
// Meridian's TRIR: 1.28 against a 1.5 target, lower is better. The
// measure was created "higher is better" in May and corrected on
// Dec 4; the history trigger wrote that correction as a new row, so
// every earlier week carried the wrong direction and read "off" on the
// grid, the board, the AI-apps read and in every Aimee answer.

const TRIR = { target: "1.5", value_type: "number" as const, target_direction: "lower_is_better" as const };
// As the database holds it: the May row with the old direction, and
// the correction's row. The old column is still there until the
// follow-up migration drops it, so it rides along here as it does in
// a real select("*").
const history = [
  { measure_id: "trir", target: "1.5", value_type: "number", target_direction: "higher_is_better", effective_from: "2026-05-15" },
  { measure_id: "trir", target: "1.5", value_type: "number", target_direction: "lower_is_better", effective_from: "2026-12-04" },
] as unknown as TargetHistoryRow[];

describe("a week is judged by the measure's direction", () => {
  it("TRIR below its lower-is-better target is good in a week before the correction", () => {
    expect(judgeWeek(TRIR, history, "2026-11-27", { number: 1.28, text: null }).status).toBe("good");
  });

  it("and the AI-apps read says it hit (red before the fix: it said missed)", () => {
    expect(weekHit(TRIR, history, { week_ending: "2026-11-27", value_number: 1.28, value_text: null }).hit).toBe(true);
  });

  it("above the target it is off, whatever the old row says", () => {
    expect(judgeWeek(TRIR, history, "2026-11-27", { number: 1.7, text: null }).status).toBe("off");
  });

  it("the target NUMBER is still the one in force that week", () => {
    const moved = [
      { measure_id: "m", target: "60", value_type: "number", effective_from: "2026-01-02" },
      { measure_id: "m", target: "80", value_type: "number", effective_from: "2026-09-04" },
    ] as TargetHistoryRow[];
    const m = { target: "80", value_type: "number" as const, target_direction: "higher_is_better" as const };
    expect(judgeWeek(m, moved, "2026-08-28", { number: 70, text: null })).toEqual({ status: "good", target: "60" });
    expect(judgeWeek(m, moved, "2026-09-04", { number: 70, text: null })).toEqual({ status: "off", target: "80" });
  });

  it("a measure with no history yet is judged by its current target", () => {
    expect(judgeWeek(TRIR, [], "2026-11-27", { number: 1.28, text: null }).status).toBe("good");
  });
});

describe("judgeValue", () => {
  const rule = { target: "55", valueType: "number" as const, direction: "lower_is_better" as const };
  it("nothing logged is unlogged, before anything else", () => {
    expect(judgeValue({ ...rule, target: null }, null)).toBe("unlogged");
    expect(judgeValue(rule, { number: null, text: null })).toBe("unlogged");
  });
  it("no target, or one that is not a number, is not judged", () => {
    expect(judgeValue({ ...rule, target: null }, { number: 43, text: null })).toBe("no_target");
    expect(judgeValue({ ...rule, target: "tbd" }, { number: 43, text: null })).toBe("no_target");
  });
  it("reads a target written with units", () => {
    expect(judgeValue({ ...rule, target: "55 days" }, { number: 43, text: null })).toBe("good");
    expect(judgeValue({ target: "$1,200", valueType: "currency", direction: "higher_is_better" }, { number: 1300, text: null })).toBe("good");
  });
  it("on the line counts as met, either way round", () => {
    expect(judgeValue(rule, { number: 55, text: null })).toBe("good");
    expect(judgeValue({ ...rule, direction: "higher_is_better" }, { number: 55, text: null })).toBe("good");
  });
  it("text matches ignoring case and spaces", () => {
    expect(judgeValue({ target: "Yes", valueType: "text", direction: "higher_is_better" }, { number: null, text: " yes " })).toBe("good");
    expect(judgeValue({ target: "Yes", valueType: "text", direction: "higher_is_better" }, { number: null, text: "no" })).toBe("off");
  });
});
