import { describe, it, expect, vi } from "vitest";

// Aimee's person block reads its counts from the facts layer, which
// counts each resolved week of a recurring commitment. Its lists of
// misses and late keeps must name those weeks too, or she reads
// "missed: 1" above "Every missed commitment ... (none)" (review on
// #721).

vi.mock("server-only", () => ({}));
vi.mock("@/lib/instances/current", () => ({ getCurrentInstanceConfig: async () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/subscriptions/service", () => ({ companyHasFeature: async () => false }));
vi.mock("@/lib/quarters/service", () => ({
  getCurrentQuarter: async () => ({
    id: "q4",
    label: "Q4 2026",
    start_date: "2026-10-01",
    end_date: "2026-12-31",
    status: "open",
  }),
}));

const TABLES: Record<string, unknown[]> = {
  profiles: [{ id: "p1", full_name: "Ray Ortiz", position: "Ops", role: "member", company_id: "co", hire_date: null, reports_to: null }],
  companies: [{ timezone: "America/Boise" }],
  commitments: [],
  commitment_occurrences: [
    {
      id: "o1",
      status: "missed",
      missed_reason: "crew pulled to Franklin Road",
      week_ending: "2026-11-13",
      resolved_by_role: "owner",
      commitments: { description: "Run the Monday safety huddle", owner_id: "p1", deleted_at: null, parked_at: null },
    },
  ],
};

const reads: Array<{ table: string; calls: string[] }> = [];

function fake() {
  return {
    from(table: string) {
      const calls: string[] = [];
      reads.push({ table, calls });
      const c: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "is", "not", "gte", "lte", "lt", "in", "order", "limit", "range", "or", "ilike"]) {
        c[m] = (...a: unknown[]) => {
          calls.push(`${m}:${String(a[0])}=${String(a[1])}`);
          return c;
        };
      }
      const data = TABLES[table] ?? [];
      c.maybeSingle = async () => ({ data: data[0] ?? null, error: null });
      c.single = async () => ({ data: data[0] ?? null, error: null });
      c.then = (r: (v: unknown) => unknown) =>
        Promise.resolve({ data, error: null, count: 0 }).then(r);
      return c;
    },
  } as never;
}

import { loadPersonRecord } from "./context";

describe("person block with a recurring commitment", () => {
  it("counts the missed week and lists it with its reason", async () => {
    const out = await loadPersonRecord(fake(), "co", "p1", "2026-12-07");
    const text = out!.personContext;
    expect(text).toMatch(/missed: 1/);
    expect(text).toMatch(/Run the Monday safety huddle \(weekly, week of 2026-11-13\)/);
    expect(text).toMatch(/reason: crew pulled to Franklin Road/);
  });

  it("lists only this company's misses, as the counts beside them are", async () => {
    reads.length = 0;
    await loadPersonRecord(fake(), "co", "p1", "2026-12-07");
    const lists = reads.filter((r) => r.calls.some((c) => c.includes("missed_reason")));
    expect(lists.length).toBe(2);
    for (const r of lists) {
      expect(
        r.calls.some((c) => c === "eq:company_id=co" || c === "eq:commitments.company_id=co"),
        `${r.table}: ${r.calls.join(" ")}`
      ).toBe(true);
    }
  });
});
