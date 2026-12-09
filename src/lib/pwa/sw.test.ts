import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";

// public/sw.js may keep nothing on the device but the offline page and
// the icons. Every page is someone's company data behind their sign-in,
// and so is every API response. This reads the worker's source, since
// the rule is about what the code is able to do at all.

const sw = readFileSync("public/sw.js", "utf8");
const code = sw.replace(/\/\/.*$/gm, ""); // comments name /api and /monitoring on purpose

describe("the service worker", () => {
  it("never writes a response into a cache: the only cache.addAll is the precache", () => {
    expect(code).not.toMatch(/\.put\s*\(/);
    expect(code.match(/\.add(All)?\s*\(/g)).toEqual([".addAll("]);
    expect(code).toMatch(/cache\.addAll\(PRECACHE\)/);
  });

  it("precaches the offline page and the icons, and nothing else", () => {
    const list = code.match(/const PRECACHE = \[([\s\S]*?)\];/);
    expect(list).not.toBeNull();
    const entries = [...list![1].matchAll(/"([^"]+)"|(OFFLINE_PAGE)/g)].map((m) => m[1] ?? "/offline.html");
    expect(entries.length).toBeGreaterThan(1);
    for (const entry of entries) {
      expect(entry === "/offline.html" || /^\/icons\/[a-z-]+\d+\.png$/.test(entry), entry).toBe(true);
      expect(existsSync(`public${entry}`), `public${entry} exists`).toBe(true);
    }
    expect(code).toMatch(/const OFFLINE_PAGE = "\/offline\.html"/);
  });

  it("has no rule that matches /api, /monitoring, or any page but the offline one", () => {
    expect(code).not.toMatch(/\/api|monitoring/);
    // The only path it ever answers from the cache is the offline page.
    expect(code.match(/caches\.match\(([^)]*)\)/g)).toEqual(["caches.match(OFFLINE_PAGE)"]);
  });

  it("answers only failed page loads, and leaves every other request to the browser", () => {
    expect(code).toMatch(/if \(request\.mode !== "navigate" \|\| request\.method !== "GET"\) return;/);
    expect(code).toMatch(/fetch\(request\)\.catch\(/);
  });

  it("has one cache, and drops any other on activation", () => {
    expect(code.match(/caches\s*\.open\(/g)).toHaveLength(1);
    expect(code).toMatch(/filter\(\(n\) => n !== CACHE\)/);
  });
});
