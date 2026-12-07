import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { followThrough, followThroughBy, loadCommitmentFacts } from "./commitments";

// A fake that records every read's filters and serves rows by table,
// sliced by .range() the way PostgREST pages.
function fakeClient(tables: Record<string, unknown[]>) {
  const reads: Array<{ table: string; calls: Array<[string, unknown[]]> }> = [];
  const client = {
    from(table: string) {
      const calls: Array<[string, unknown[]]> = [];
      reads.push({ table, calls });
      let slice: [number, number] | null = null;
      const c: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "gte", "lte", "in", "order"]) {
        c[m] = (...args: unknown[]) => {
          calls.push([m, args]);
          return c;
        };
      }
      c.range = (from: number, to: number) => {
        slice = [from, to];
        return c;
      };
      c.then = (resolve: (v: unknown) => unknown) => {
        const all = tables[table] ?? [];
        const data = slice ? all.slice(slice[0], slice[1] + 1) : all;
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return c;
    },
  };
  return { client: client as never, reads };
}

const WINDOW = { from: "2026-07-03", to: "2026-09-25" };

describe("loadCommitmentFacts", () => {
  it("reads past PostgREST's 1000-row cap", async () => {
    const rows = Array.from({ length: 2345 }, (_, i) => ({
      id: `c${i}`,
      status: "kept_on_time",
      due_date: "2026-08-01",
      week_ending: "2026-08-07",
      owner_id: "p1",
    }));
    const { client } = fakeClient({ commitments: rows, commitment_occurrences: [] });
    const facts = await loadCommitmentFacts(client, { companyId: "co", window: WINDOW });
    expect(facts).toHaveLength(2345);
  });

  it("counts each resolved week of a recurring commitment, under its owner", async () => {
    const { client } = fakeClient({
      commitments: [
        { id: "c1", status: "open", due_date: "2026-09-25", week_ending: "2026-09-25", owner_id: "p1" },
      ],
      commitment_occurrences: [
        { id: "o1", status: "kept_on_time", week_ending: "2026-08-07", commitments: { owner_id: "p1" } },
        { id: "o2", status: "missed", week_ending: "2026-08-14", commitments: { owner_id: "p1" } },
      ],
    });
    const facts = await loadCommitmentFacts(client, { companyId: "co", window: WINDOW });
    expect(facts.filter((f) => f.occurrence)).toEqual([
      { status: "kept_on_time", due_date: null, week_ending: "2026-08-07", owner_id: "p1", occurrence: true },
      { status: "missed", due_date: null, week_ending: "2026-08-14", owner_id: "p1", occurrence: true },
    ]);
    // Without the weeks this person read as nothing resolved (null).
    expect(followThrough(facts, "2026-09-02").rate).toBe(50);
  });

  it("leaves deleted and parked rows out of both reads, and scopes to the company", async () => {
    const { client, reads } = fakeClient({ commitments: [], commitment_occurrences: [] });
    await loadCommitmentFacts(client, { companyId: "co", window: WINDOW, ownerIds: ["p1"] });
    const c = reads.find((r) => r.table === "commitments")!.calls;
    const o = reads.find((r) => r.table === "commitment_occurrences")!.calls;
    expect(c).toContainEqual(["is", ["deleted_at", null]]);
    expect(c).toContainEqual(["is", ["parked_at", null]]);
    expect(c).toContainEqual(["eq", ["company_id", "co"]]);
    expect(c).toContainEqual(["in", ["owner_id", ["p1"]]]);
    expect(o).toContainEqual(["is", ["commitments.deleted_at", null]]);
    expect(o).toContainEqual(["is", ["commitments.parked_at", null]]);
    expect(o).toContainEqual(["eq", ["commitments.company_id", "co"]]);
    expect(o).toContainEqual(["in", ["commitments.owner_id", ["p1"]]]);
  });

  it("reads nothing for an empty owner list", async () => {
    const { client, reads } = fakeClient({});
    expect(
      await loadCommitmentFacts(client, { companyId: "co", window: WINDOW, ownerIds: [] })
    ).toEqual([]);
    expect(reads).toHaveLength(0);
  });
});

describe("followThroughBy", () => {
  const row = (status: string, owner: string | null, due: string | null = "2026-08-28") => ({
    status,
    due_date: due,
    week_ending: "2026-08-28",
    owner_id: owner,
    occurrence: false,
  });

  it("counts an overdue open commitment against its owner, as the company figure does", () => {
    // The legacy per-person rule left this out, so p1 read 100% on the
    // People list while the dashboard counted the overdue one.
    const rows = [row("kept_on_time", "p1"), row("open", "p1")];
    expect(followThroughBy(rows, (r) => r.owner_id, "2026-09-02").get("p1")?.rate).toBe(50);
    expect(followThrough(rows, "2026-09-02").rate).toBe(50);
  });

  it("leaves unassigned rows out of every person but in the company", () => {
    const rows = [row("kept_on_time", "p1"), row("missed", null)];
    const by = followThroughBy(rows, (r) => r.owner_id, "2026-09-02");
    expect([...by.keys()]).toEqual(["p1"]);
    expect(followThrough(rows, "2026-09-02").rate).toBe(50);
  });
});

// Decision 9 (0342): a commitment closed with its issue is neither kept
// nor missed, and the rule leaves it out of both sides.
describe("followThrough and closed with the issue", () => {
  it("leaves a commitment closed with its issue out of the rate", () => {
    const today = "2026-12-07";
    const base = [
      { status: "kept_on_time", due_date: "2026-12-01" },
      { status: "missed", due_date: "2026-12-01" },
    ];
    const without = followThrough(base, today);
    const withClosed = followThrough(
      [...base, { status: "closed_with_issue", due_date: "2026-11-01" }, { status: "closed_with_issue", due_date: "2026-12-31" }],
      today
    );
    expect(withClosed).toEqual(without);
    expect(withClosed.rate).toBe(without.rate);
  });
});
