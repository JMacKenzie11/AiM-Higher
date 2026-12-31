import { beforeEach, describe, expect, it, vi } from "vitest";

// The rule that matters here: a file is signed with the service role,
// so the ONLY thing standing between a person and a file is the row
// read made as them. No row, no signing.

const mocks = vi.hoisted(() => ({
  row: null as { file_name: string; storage_path: string } | null,
  rowReads: [] as unknown[][],
  sign: vi.fn(),
  bucket: vi.fn(),
  adminFrom: vi.fn(),
  requireProfile: vi.fn(async () => ({})),
}));

vi.mock("@/lib/instances/current", () => ({
  getCurrentInstanceConfig: async () => ({}),
}));
vi.mock("@/lib/auth/current-user", () => ({
  requireProfile: mocks.requireProfile,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => {
          mocks.rowReads.push([table, column, value]);
          return { maybeSingle: async () => ({ data: mocks.row }) };
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: async () => ({
    from: mocks.adminFrom,
    storage: {
      from: (bucket: string) => {
        mocks.bucket(bucket);
        return { createSignedUrl: mocks.sign };
      },
    },
  }),
}));

import { GET } from "@/app/api/classroom/attachments/[id]/route";

const ID = "11111111-2222-4333-8444-555555555555";
const get = (id: string) =>
  GET(new Request(`http://t/api/classroom/attachments/${id}`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rowReads.length = 0;
  mocks.row = { file_name: "Worksheet.pdf", storage_path: "t1/x-Worksheet.pdf" };
  mocks.sign.mockResolvedValue({ data: { signedUrl: "https://files.test/s" } });
});

describe("downloading a section's file", () => {
  it("signs the row the caller can read and redirects to it", async () => {
    const res = await get(ID);
    expect(mocks.requireProfile).toHaveBeenCalled();
    expect(mocks.rowReads).toEqual([["classroom_attachments", "id", ID]]);
    expect(mocks.bucket).toHaveBeenCalledWith("classroom-attachments");
    expect(mocks.sign).toHaveBeenCalledWith("t1/x-Worksheet.pdf", 60, {
      download: "Worksheet.pdf",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://files.test/s");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("signs nothing when the caller can't read the row", async () => {
    mocks.row = null;
    const res = await get(ID);
    expect(res.status).toBe(404);
    expect(mocks.sign).not.toHaveBeenCalled();
    // Nor does it look the row up a second time with the service role.
    expect(mocks.adminFrom).not.toHaveBeenCalled();
  });

  it("refuses an id that isn't one", async () => {
    expect((await get("../secret")).status).toBe(404);
    expect(mocks.rowReads).toEqual([]);
  });

  it("answers 404 when storage has lost the file", async () => {
    mocks.sign.mockResolvedValue({ data: null });
    expect((await get(ID)).status).toBe(404);
  });
});
