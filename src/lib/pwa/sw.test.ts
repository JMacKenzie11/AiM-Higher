import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// public/sw.js keeps nothing on the device and handles no requests. Every page is someone's company data behind their sign-in,
// and so is every API response. This reads the worker's source, since
// the rule is about what the code is able to do at all.

const sw = readFileSync("public/sw.js", "utf8");
const code = sw.replace(/\/\/.*$/gm, ""); // comments name /api and /monitoring on purpose

describe("the service worker", () => {
  it("handles no requests: no fetch handler, so a page load never depends on it", () => {
    // Safari runs the worker in the page's process; a crash there failed
    // page loads with "Service Worker context closed" (2026-12-09).
    expect(code).not.toMatch(/addEventListener\(\s*"fetch"/);
    expect(code).not.toMatch(/respondWith/);
  });

  it("keeps nothing on the device, and deletes what an earlier version kept", () => {
    expect(code).not.toMatch(/caches\s*\.open\(|\.put\s*\(|\.add(All)?\s*\(/);
    expect(code).toMatch(/names\.map\(\(n\) => caches\.delete\(n\)\)/);
    expect(code).not.toMatch(/\/api|monitoring/);
  });

  it("shows a reminder with the app icon and one shared tag, opening only a path in this app", () => {
    expect(code).toMatch(/addEventListener\("push"/);
    expect(code).toMatch(/showNotification\(/);
    expect(code).toMatch(/tag: typeof msg\.tag === "string" \? msg\.tag : "aims-reminder"/);
    // A url from the message is used only when it is a path here.
    expect(code).toMatch(/appPath\(msg\.url\)/);
    expect(code).toMatch(/new URL\(path, self\.location\.origin\)/);
  });

  it("on a tap, tells an open AiMS-HQ window where to go and focuses it, or opens one", () => {
    expect(code).toMatch(/addEventListener\("notificationclick"/);
    // Not WindowClient.navigate(): missing or refused in Safari, so an
    // iPhone tap only brought the app forward.
    expect(code).not.toMatch(/\.navigate\(/);
    expect(code).toMatch(/open\.postMessage\(\{ type: "aims-open", url: target \}\)/);
    expect(code).toMatch(/\.focus\(\)/);
    expect(code).toMatch(/openWindow\(target\)/);
  });

  it("keeps a tapped address for a minute, for the first page of an app the tap started", () => {
    expect(code).toMatch(/pendingOpen = \{ url: target, at: Date\.now\(\) \}/);
    expect(code).toMatch(/event\.data\.type !== "aims-ready"/);
    expect(code).toMatch(/Date\.now\(\) - pending\.at < 60000/);
  });

  it("opens only a path in this app, never a //host address", () => {
    expect(code).toMatch(/url\.charAt\(0\) === "\/" && url\.charAt\(1\) !== "\/" && url\.charAt\(1\) !== "\\\\"/);
    expect(code).toMatch(/appPath\(event\.notification\.data && event\.notification\.data\.url\)/);
  });
});

