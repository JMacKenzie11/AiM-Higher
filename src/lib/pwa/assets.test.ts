import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { APP_COLOURS } from "./colours.generated";

// The app's generated files (scripts/pwa/build-app-assets.mts) against
// the brand tokens they were drawn from. A token changed without
// rerunning the script fails here.

const token = (file: string, name: string) =>
  readFileSync(file, "utf8").match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`))![1].toUpperCase();

describe("the installed app's files", () => {
  it("use the navy and sand of the AiMS tokens", () => {
    expect(APP_COLOURS.aims.navy).toBe(token("brand/tokens.css", "aims-navy"));
    expect(APP_COLOURS.aims.sand).toBe(token("brand/tokens.css", "aims-sand"));
  });

  it("have every icon the manifest and the iPhone tags name", () => {
    for (const brand of ["aims"])
      for (const f of ["192", "512", "maskable-512", "apple-180"]) expect(existsSync(`public/icons/${brand}-${f}.png`), `${brand}-${f}`).toBe(true);
  });
});
