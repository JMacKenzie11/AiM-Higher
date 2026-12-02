import { describe, expect, it } from "vitest";
import { hashIp, leadKey, signLead, verifyLead } from "./token";

const key = leadKey("service-key-a");
const id = "4f6c1c9e-2b7a-4c55-9d1e-0a1b2c3d4e5f";

describe("lead links", () => {
  it("round-trips a signed lead id", () => {
    expect(verifyLead(signLead(id, key), key)).toBe(id);
  });

  it("refuses a bare id, a changed id, a changed signature and another key", () => {
    const token = signLead(id, key);
    expect(verifyLead(id, key)).toBeNull();
    expect(verifyLead(token.replace("4f6c", "5f6c"), key)).toBeNull();
    expect(verifyLead(token.slice(0, -2) + "xx", key)).toBeNull();
    expect(verifyLead(token, leadKey("service-key-b"))).toBeNull();
    expect(verifyLead(undefined, key)).toBeNull();
  });

  it("hashes an address the same way each time, without keeping it", () => {
    expect(hashIp("203.0.113.7", key)).toBe(hashIp("203.0.113.7", key));
    expect(hashIp("203.0.113.7", key)).not.toContain("203");
  });
});
