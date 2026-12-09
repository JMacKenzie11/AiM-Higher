import { describe, expect, it } from "vitest";
import { isAppLaunch, LAUNCH_NEXT, launchScreenHtml } from "./launch";

const params = (q: string) => new URLSearchParams(q);

describe("isAppLaunch", () => {
  it("is the installed app's first request", () => {
    expect(isAppLaunch("/", params("source=app"))).toBe(true);
  });

  it("is not the request the launch screen sends on, or it would loop", () => {
    expect(isAppLaunch("/", params("source=app&launched=1"))).toBe(false);
    expect(LAUNCH_NEXT).toBe("/?source=app&launched=1");
    const next = new URL(LAUNCH_NEXT, "https://aims-hq.com");
    expect(isAppLaunch(next.pathname, next.searchParams)).toBe(false);
  });

  it("leaves the public landing page and every other path alone", () => {
    expect(isAppLaunch("/", params(""))).toBe(false);
    expect(isAppLaunch("/dashboard", params("source=app"))).toBe(false);
    expect(isAppLaunch("/", params("source=web"))).toBe(false);
  });
});

describe("launchScreenHtml", () => {
  const html = launchScreenHtml();

  it("sends the app on, with a fallback when scripts are off", () => {
    expect(html).toContain(`location.replace("${LAUNCH_NEXT}")`);
    expect(html).toContain(`url=/?source=app&amp;launched=1`);
  });

  it("needs nothing else to paint: no stylesheet, image or script file", () => {
    expect(html).not.toMatch(/<link\b/);
    expect(html).not.toMatch(/<img\b/);
    expect(html).not.toMatch(/<script[^>]+src=/);
  });

  it("matches the manifest's background, so there is no flash between them", () => {
    expect(html).toContain("background:#1F3352");
  });

  it("keeps still for anyone who asks for reduced motion", () => {
    expect(html).toContain("prefers-reduced-motion:reduce");
  });
});
