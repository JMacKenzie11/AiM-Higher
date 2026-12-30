import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { PRIMARY_RULE, scanRepo, scanText, selfTest } from "./check-brand.ts";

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

  it("reads a primary-named class across lines and through a grouped selector", () => {
    const grouped = ['.cancel,', '.confirmPrimary {', '  composes: btnSecondary from "ui.module.css";', '}'].join("\n");
    const got = scanText("x.css", grouped);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ rule: PRIMARY_RULE, line: 1 });
    const exempt = ['/* brand-exempt: a primary-looking secondary on purpose */', '.suggestPrimary {', '  composes: btnGhost from "ui.module.css";', '}'].join("\n");
    expect(scanText("x.css", exempt)).toEqual([]);
    expect(scanText("x.tsx", '.primary { composes: btnSecondary; }')).toEqual([]);
    const after = ['.primaryButton { composes: btnSecondary from "ui.module.css"; }', '/* brand-exempt: avatar */', '.a { color: red; }'].join("\n");
    expect(scanText("x.css", after)).toHaveLength(1);
  });

  it("finds nothing in the repository today", () => {
    expect(scanRepo()).toEqual([]);
  });

  it("keeps the Aimee launcher round (the guard accepts token radii, so pin it)", () => {
    const css = fs.readFileSync("src/components/aimee/AimeeLauncher.module.css", "utf8");
    const launcher = css.match(/\.launcher\s*\{[^}]*\}/)?.[0] ?? "";
    expect(launcher).toMatch(/border-radius:\s*var\(--radius-round\)/);
  });
});
