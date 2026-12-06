import { describe, it, expect } from "vitest";
import { groupOpenCommitments } from "./CascadePriorityRow";
import type { CommitmentWithMeta } from "@/lib/commitments/service";

// An action plan's open commitments under Late, This week and Later
// (the navy tiles, 2026-12-05). Today is Saturday 5 Dec; this week's
// Friday is the 11th.
const c = (id: string, due_date: string) => ({ id, due_date, status: "open" }) as unknown as CommitmentWithMeta;

describe("groupOpenCommitments", () => {
  it("puts each where a team reads it, and leaves empty groups out", () => {
    const groups = groupOpenCommitments(
      [c("a", "2026-12-02"), c("b", "2026-12-05"), c("c", "2026-12-11"), c("d", "2026-12-18")],
      "2026-12-05",
      "2026-12-11"
    );
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([
      ["Late", ["a"]],
      ["This week", ["b", "c"]],
      ["Later", ["d"]],
    ]);
    expect(groupOpenCommitments([c("x", "2026-12-20")], "2026-12-05", "2026-12-11").map((g) => g.label)).toEqual([
      "Later",
    ]);
  });
});
