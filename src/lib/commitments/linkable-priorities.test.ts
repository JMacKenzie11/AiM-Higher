import { describe, it, expect } from "vitest";
import { groupLinkablePriorities, priorityGroups, sortByTitle } from "./linkable-priorities";

// The Linked to list Jason asked for on Benson Seafood (2026-12-05):
// open priorities only (the query leaves complete and archived out),
// grouped by what each sits under in the plan's order, A to Z inside a
// group.

const row = (id: string, title: string, sort_order = 0) => ({
  id,
  title,
  sort_order,
  created_at: "2026-01-01",
});

describe("groupLinkablePriorities", () => {
  const sfas = [row("fa1", "Strategic Focus Area #1", 0), row("fa2", "Strategic Focus Area #2", 1)];
  const goals = [
    { ...row("g1", "Drive continuous improvements"), sfa_id: "fa2" },
    { ...row("g2", "Goal on its own"), sfa_id: null },
  ];
  const p = (id: string, title: string, annual_goal_id: string | null, sfa_id: string | null) => ({
    id,
    title,
    annual_goal_id,
    sfa_id,
  });

  const out = groupLinkablePriorities(sfas, goals, [
    p("a", "Regular plant production meeting", "g1", null),
    p("b", "All SOPs implemented", "g1", null),
    p("c", "Just do - Weekly employee appreciation", null, "fa2"),
    p("d", "Just Do - Develop a strategy", null, "fa1"),
    p("e", "Just do - Continue expanding", null, "fa1"),
    p("f", "On the orphan goal", "g2", null),
    p("g", "Linked to nothing", null, null),
    p("h", "Parent archived", "gone", null),
  ]);

  it("follows the plan's order, goals before a focus area's own priorities", () => {
    expect(out.map((o) => o.id)).toEqual(["e", "d", "b", "a", "c", "f", "g", "h"]);
  });

  it("labels each group by what it sits under", () => {
    expect(out.find((o) => o.id === "a")!.group).toBe("Strategic Focus Area #2 › Drive continuous improvements");
    expect(out.find((o) => o.id === "c")!.group).toBe("Strategic Focus Area #2");
    expect(out.find((o) => o.id === "f")!.group).toBe("Goal on its own");
    // Nothing, or a parent that is off the plan: the last group.
    expect(out.find((o) => o.id === "g")!.group).toBeNull();
    expect(out.find((o) => o.id === "h")!.group).toBeNull();
  });

  it("groups into runs a <select> can show", () => {
    expect(priorityGroups(out).map((g) => [g.group, g.options.length])).toEqual([
      ["Strategic Focus Area #1", 2],
      ["Strategic Focus Area #2 › Drive continuous improvements", 2],
      ["Strategic Focus Area #2", 1],
      ["Goal on its own", 1],
      [null, 2],
    ]);
  });
});

describe("sortByTitle", () => {
  it("ignores case and reads numbers as numbers", () => {
    const titles = ["Just do - b", "10 people", "Just Do - a", "2 distributors", "all SOPs"];
    expect(sortByTitle(titles.map((title) => ({ title }))).map((t) => t.title)).toEqual([
      "2 distributors",
      "10 people",
      "all SOPs",
      "Just Do - a",
      "Just do - b",
    ]);
  });
});
