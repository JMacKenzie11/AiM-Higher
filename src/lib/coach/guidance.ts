import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { dataBlocks, type Guidance } from "./guidance-blocks";

export { dataBlocks };

// GUIDANCE THAT COMES WITH ITS DATA (Jason, 2026-11-26). How to use a
// strengths profile used to sit in leadership-coach.md and went out on
// every message. It now rides on the latest user turn beside the block
// it is about, and only when that block is there (guidance-blocks.ts).
// Read once per server instance.
let loaded: Promise<Guidance> | null = null;

export function loadGuidance(): Promise<Guidance> {
  loaded ??= (async () => {
    const dir = path.join(process.cwd(), "prompts", "guidance");
    const strengths = await fs.readFile(path.join(dir, "strengths.md"), "utf8");
    return { strengths: strengths.trim() };
  })();
  loaded.catch(() => {
    loaded = null;
  });
  return loaded;
}
