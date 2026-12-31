import { beforeEach, describe, expect, it, vi } from "vitest";

// A section slug is unique only within its lesson (0149). Two ways a
// link built on the slug alone went wrong: Aimee handed them out, and
// the old /classroom/trainings/<slug> route found two rows and showed
// not-found. The fake errors on two rows exactly as PostgREST does.

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
}));

vi.mock("@/lib/instances/current", () => ({
  getCurrentInstanceConfig: async () => ({}),
}));
vi.mock("@/lib/subscriptions/service", () => ({
  companyHasFeature: async (_: string, f: string) => f === "classroom",
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: (table: string) => {
      let rows = [...(mocks.tables[table] ?? [])];
      const chain: Record<string, unknown> = {};
      Object.assign(chain, {
        select: () => chain,
        or: () => chain,
        ilike: () => chain,
        eq: (c: string, v: unknown) => {
          rows = rows.filter((r) => r[c] === v);
          return chain;
        },
        order: (c: string) => {
          rows.sort((a, b) => String(a[c]).localeCompare(String(b[c])));
          return chain;
        },
        limit: (n: number) => {
          rows = rows.slice(0, n);
          return chain;
        },
        maybeSingle: async () =>
          rows.length > 1
            ? { data: null, error: { code: "PGRST116" } }
            : { data: rows[0] ?? null, error: null },
        then: (r: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(r),
      });
      return chain;
    },
  }),
}));

import { getTrainingBySlug } from "./service";
import { buildCoachTools } from "@/lib/coach/tools";

beforeEach(() => {
  mocks.tables = {
    classroom_lessons: [],
    classroom_attachments: [],
    classroom_trainings: [
      { id: "new", slug: "intro", title: "Intro", lesson_id: "l2", created_at: "2026-06-01", lesson: { slug: "vision" } },
      { id: "old", slug: "intro", title: "Intro", lesson_id: "l1", created_at: "2026-01-01", lesson: { slug: "plan" } },
    ],
  };
});

describe("links to a section whose slug two lessons use", () => {
  it("Aimee gives each one its own lesson's link", async () => {
    const tools = await buildCoachTools({ companyId: "c1" } as never);
    const search = tools.find((t) => t.definition.name === "search_classroom")!;
    const out = (await search.handler({ query: "intro" })) as {
      results: { url: string }[];
    };
    expect(out.results.map((r) => r.url)).toEqual([
      "/classroom/lessons/vision/intro",
      "/classroom/lessons/plan/intro",
    ]);
  });

  it("an old link opens the section that had the slug first", async () => {
    mocks.tables.classroom_lessons = [
      { id: "l1", slug: "plan" },
      { id: "l2", slug: "vision" },
    ];
    expect((await getTrainingBySlug("intro"))?.lesson.slug).toBe("plan");
  });
});
