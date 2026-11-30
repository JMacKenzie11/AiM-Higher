import { describe, it, expect } from "vitest";
import { commitmentChips, issueChips, type CommitmentFacts } from "./drawer-chips";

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
