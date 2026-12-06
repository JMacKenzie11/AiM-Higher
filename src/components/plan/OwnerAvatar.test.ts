import { describe, it, expect } from "vitest";
import { avatarFill, initials } from "./OwnerAvatar";

describe("initials", () => {
  it("takes the first and last name's letters", () => {
    expect(initials("Casey Benson")).toBe("CB");
    expect(initials("Darlene Mary Clinch")).toBe("DC");
    expect(initials("  lori  ")).toBe("L");
    expect(initials("")).toBe("?");
  });
});

describe("avatarFill", () => {
  it("gives a person the same colour every time", () => {
    expect(avatarFill("Casey Benson")).toBe(avatarFill("Casey Benson"));
    expect([0, 1, 2]).toContain(avatarFill("Darlene Clinch"));
  });
});
