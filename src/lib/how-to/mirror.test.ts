import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const primaryRows: Record<string, unknown>[] = [];
vi.mock("@/lib/instances/registry", () => ({
  lookupInstance: vi.fn(async (s: string) => (s === "@" ? { subdomain: "@" } : null)),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(async () => fakeClient(primaryRows).client),
}));

import { mirrorCatalogTo, readPrimaryCatalog, mirrorLine } from "./mirror";

type Row = Record<string, unknown>;

// Just enough of the query builder for the mirror: select→order→range
// (served in pages of at most 1000, as PostgREST caps a response),
// delete→in, upsert.
function fakeClient(rows: Row[]) {
  const writes: { deleted: string[]; upserted: Row[] } = { deleted: [], upserted: [] };
  const client = {
    from: () => ({
      select: () => ({
        order: () => ({
          range: async (from: number, to: number) => ({ data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null }),
        }),
      }),
      delete: () => ({
        in: async (_col: string, ids: string[]) => {
          writes.deleted.push(...ids);
          return { error: null };
        },
      }),
      upsert: async (upserted: Row[]) => {
        writes.upserted.push(...upserted);
        return { error: null };
      },
    }),
  };
  return { client: client as never, writes };
}

const video = (id: string, title: string, extra: Row = {}): Row => ({
  id,
  task_key: `t.${id}`,
  title,
  video_url: `https://vimeo.com/1${id}`,
  archived: false,
  recording_id: `rec-${id}`,
  added_by: `prof-${id}`,
  updated_at: "2026-12-08T00:00:00Z",
  ...extra,
});

beforeEach(() => {
  primaryRows.length = 0;
});

describe("the how-to catalog mirror", () => {
  it("leaves the primary alone: it is the source", async () => {
    const { client, writes } = fakeClient([]);
    expect(await mirrorCatalogTo("@", client, [video("1", "Add")])).toEqual({ source: true });
    expect(writes).toEqual({ deleted: [], upserted: [] });
  });

  it("adds what a target lacks, corrects what drifted, and removes what the primary no longer has", async () => {
    const source = [video("1", "Add"), video("2", "Close out")];
    const { client, writes } = fakeClient([video("2", "Close out, old title"), video("9", "Gone from the primary")]);
    const r = await mirrorCatalogTo("promiseone", client, source);
    expect(r).toEqual({ source: false, inserted: 1, updated: 1, deleted: 1, unchanged: 0 });
    expect(writes.deleted).toEqual(["9"]);
    expect(writes.upserted.map((x) => x.id).sort()).toEqual(["1", "2"]);
    expect(mirrorLine(r)).toBe("+1 ~1 -1 (0 unchanged)");
  });

  it("never carries the primary's recording or profile ids, which name nothing on a target", async () => {
    const { client, writes } = fakeClient([]);
    await mirrorCatalogTo("promiseone", client, [video("1", "Add")]);
    expect(writes.upserted[0]).not.toHaveProperty("recording_id");
    expect(writes.upserted[0]).not.toHaveProperty("added_by");
  });

  it("writes nothing to a target already in step", async () => {
    const { client, writes } = fakeClient([video("1", "Add", { recording_id: null, added_by: null })]);
    const r = await mirrorCatalogTo("promiseone", client, [video("1", "Add")]);
    expect(r).toMatchObject({ inserted: 0, updated: 0, deleted: 0, unchanged: 1 });
    expect(writes).toEqual({ deleted: [], upserted: [] });
  });

  it("refuses an empty source, which would delete every instance's videos", async () => {
    await expect(readPrimaryCatalog()).rejects.toThrow(/empty on the primary/);
  });

  it("reads the primary's catalog when it has one", async () => {
    primaryRows.push(video("1", "Add"));
    expect(await readPrimaryCatalog()).toHaveLength(1);
  });

  it("reads every page, so a target is never trimmed to the first thousand", async () => {
    const many = Array.from({ length: 2500 }, (_, i) => video(String(i).padStart(4, "0"), `Video ${i}`));
    primaryRows.push(...many);
    const source = await readPrimaryCatalog();
    expect(source).toHaveLength(2500);
    const { client, writes } = fakeClient(many.map((v) => ({ ...v, recording_id: null, added_by: null })));
    const r = await mirrorCatalogTo("promiseone", client, source);
    expect(r).toMatchObject({ deleted: 0, unchanged: 2500 });
    expect(writes.deleted).toEqual([]);
  });
});
