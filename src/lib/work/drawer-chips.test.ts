import { describe, it, expect } from "vitest";
import { commitmentChips, functionChips, issueChips, measureChips, type CommitmentFacts } from "./drawer-chips";

const base: CommitmentFacts = {
  status: "open", due_date: "2026-11-20", due_date_defaulted: false, parked_at: null, is_ongoing: false,
  owner: { full_name: "Dana Marsh" }, priority: { title: "Faster quoting" }, issue: null, functionalArea: null,
};

describe("commitmentChips", () => {
  it("says how late an open commitment is, then whose it is and what it is for", () => {
    expect(commitmentChips(base, "2026-11-29")).toEqual([
      { label: "9 days overdue", tone: "late" },
      { label: "Dana Marsh", tone: "plain" },
      { label: "Faster quoting", tone: "plain" },
    ]);
  });
  it("one day, today, a date ahead, and the one-week floor", () => {
    expect(commitmentChips(base, "2026-11-21")[0].label).toBe("1 day overdue");
    expect(commitmentChips(base, "2026-11-20")[0]).toEqual({ label: "Due today", tone: "lime" });
    expect(commitmentChips(base, "2026-11-18")[0].label).toBe("Due Nov 20");
    expect(commitmentChips({ ...base, due_date_defaulted: true }, "2026-11-18")[0].label).toBe("By next meeting");
  });
  it("kept, kept late, parked, unassigned, weekly and an issue link", () => {
    expect(commitmentChips({ ...base, status: "kept_on_time" }, "2026-11-29")[0]).toEqual({ label: "Kept", tone: "good" });
    expect(commitmentChips({ ...base, status: "kept_late" }, "2026-11-29")[0].label).toBe("Kept late");
    expect(commitmentChips({ ...base, parked_at: "2026-11-01" }, "2026-11-29")[0].label).toBe("Parked");
    const c = commitmentChips({ ...base, owner: null, priority: null, issue: { title: "Quotes are slow" }, is_ongoing: true }, "2026-11-18");
    expect(c.map((x) => x.label)).toEqual(["Due Nov 20", "Weekly", "Unassigned", "Issue: Quotes are slow"]);
  });
});

describe("issueChips", () => {
  it("open, where it came from, and its open commitments", () => {
    expect(issueChips({ status: "open", source_meeting_id: "m", resolved_at: null, commitments: [
      { status: "open", parked_at: null }, { status: "open", parked_at: "x" }, { status: "kept_on_time", parked_at: null },
    ] }).map((c) => c.label)).toEqual(["Open", "From a meeting", "1 open commitment"]);
  });
  it("resolved with its date, added by hand, none open", () => {
    expect(issueChips({ status: "resolved", source_meeting_id: null, resolved_at: "2026-11-18T10:00:00Z", commitments: [] }).map((c) => c.label))
      .toEqual(["Resolved Nov 18", "Added by hand", "No open commitments"]);
  });
});

describe("an owner who left the team", () => {
  it("is not called Unassigned", () => {
    expect(commitmentChips({ ...base, owner: null, owner_id: "gone" }, "2026-11-18")[1].label).toBe("Someone no longer on the team");
    expect(commitmentChips({ ...base, owner: null, owner_id: null }, "2026-11-18")[1].label).toBe("Unassigned");
  });
});

describe("functionChips", () => {
  it("seat, parent, responsibilities and what sits under it", () => {
    expect(functionChips({ seatHolder: { full_name: "Rachel Stone" }, parent: { title: "Integrator" }, children: [1, 2], roles: [1, 2, 3, 4] }).map((c) => c.label))
      .toEqual(["Seat: Rachel Stone", "Reports to Integrator", "4 responsibilities", "2 under it"]);
  });
  it("an empty seat stands out, and a top box says so", () => {
    const c = functionChips({ seatHolder: null, parent: null, children: [], roles: [] });
    expect(c[0]).toEqual({ label: "Seat empty", tone: "late" });
    expect(c.map((x) => x.label)).toEqual(["Seat empty", "Top of the chart", "No responsibilities yet"]);
  });
});

describe("measureChips", () => {
  const cell = (weekEnding: string, status: "good" | "off" | "unlogged" | "no_target", expected = true) => ({ weekEnding, status, expected });
  const m = { functionTitle: "Operations", frequencyLabel: "Weekly", target: "95%" };
  it("counts the run of on-target weeks back from the latest logged one", () => {
    const chips = measureChips({ ...m, cells: [cell("2026-11-06", "off"), cell("2026-11-13", "good"), cell("2026-11-20", "good"), cell("2026-11-27", "unlogged")] }, "2026-11-29");
    expect(chips.map((c) => c.label)).toEqual(["Operations", "Weekly", "Target 95%", "On target 2 times running"]);
  });
  it("flags the latest off-target week", () => {
    expect(measureChips({ ...m, cells: [cell("2026-11-20", "good"), cell("2026-11-27", "off")] }, "2026-11-29").at(-1)).toEqual({ label: "Off target last time", tone: "late" });
  });
  it("says nothing about results with no target or nothing logged", () => {
    expect(measureChips({ ...m, target: null, cells: [cell("2026-11-27", "good")] }, "2026-11-29").map((c) => c.label)).toEqual(["Operations", "Weekly", "No target"]);
    expect(measureChips({ ...m, cells: [cell("2026-11-27", "unlogged")] }, "2026-11-29")).toHaveLength(3);
  });
});
