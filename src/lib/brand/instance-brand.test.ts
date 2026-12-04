import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { parseBrand } from "./instance-brand";

describe("parseBrand", () => {
  it("is SOAR only for soar", () => {
    expect(parseBrand("soar")).toBe("soar");
  });

  it("is AiMS for anything else", () => {
    expect(parseBrand("aims")).toBe("aims");
    expect(parseBrand(undefined)).toBe("aims");
    expect(parseBrand(null)).toBe("aims");
    expect(parseBrand("SOAR ")).toBe("aims");
  });
});
