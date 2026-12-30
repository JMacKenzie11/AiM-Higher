import { describe, expect, it } from "vitest";
import { scanRepo, scanText, selfTest } from "./check-brand.ts";

describe("check:brand", () => {
  it("catches every planted violation and passes every clean snippet", () => {
    expect(selfTest()).toEqual([]);
  });

  it("honours an exemption on the line above, and no further than three lines", () => {
    const css = ["/* brand-exempt: avatar */", ".a {", "  border-radius: 50%;", "}"].join("\n");
    expect(scanText("x.css", css)).toEqual([]);
    const far = ["/* brand-exempt: avatar */", "", "", "", ".a { border-radius: 50%; }"].join("\n");
    expect(scanText("x.css", far)).toHaveLength(1);
  });

  it("does not read a dash in a multi-line JSX comment as copy", () => {
    const tsx = ["{/* a note", "   that goes on \u2014 and on */}", "<p>ok</p>"].join("\n");
    expect(scanText("x.tsx", tsx)).toEqual([]);
  });

  it("finds nothing in the repository today", () => {
    expect(scanRepo()).toEqual([]);
  });
});
