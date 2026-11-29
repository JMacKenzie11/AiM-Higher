import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { FRESH_DESIGN_DAYS, isFreshDesign, type WorkshopDesign } from "./service";

const design = (createdAt: string): WorkshopDesign => ({ id: "d", companyId: "c", title: "t", briefs: {}, createdBy: null, createdAt, archivedAt: null });

describe("which design step 3 carries on with", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  it("continues a design under six months old", () => {
    expect(isFreshDesign(design("2026-09-01T00:00:00Z"), now)).toBe(true);
  });
  it("offers a new one first for a design from last year", () => {
    expect(isFreshDesign(design("2025-11-01T00:00:00Z"), now)).toBe(false);
  });
  it("turns at six months", () => {
    expect(FRESH_DESIGN_DAYS).toBe(180);
    expect(isFreshDesign(design(new Date(now.getTime() - 181 * 86400000).toISOString()), now)).toBe(false);
  });
});

describe("archive and delete (0333)", () => {
  it("deletes only a design with nothing confirmed", async () => {
    const { canDeleteDesign, confirmedPhases } = await import("./service");
    expect(canDeleteDesign({ briefs: {} })).toBe(true);
    const confirmed = { briefs: { initiate: {} as never } };
    expect(canDeleteDesign(confirmed)).toBe(false);
    expect(confirmedPhases(confirmed)).toBe(1);
  });
});
