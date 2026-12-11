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
  });

  it("moves on only after it has painted, never from the head", () => {
    // A redirect in <head> starts the next navigation before <body>
    // exists, and a browser may then never paint the launch screen:
    // the blank window this replaces (review on #751).
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).not.toContain("location.replace");
    expect(html).toMatch(/requestAnimationFrame\(function\(\)\{requestAnimationFrame\(function\(\)\{location\.replace/);
    expect(html.indexOf("location.replace")).toBeGreaterThan(html.indexOf('class="logo"'));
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

  it("shows no text, only the animated logo (Jason, 2026-12-09)", () => {
    const body = html.slice(html.indexOf("<body>"), html.indexOf("<script>", html.indexOf("<body>")));
    expect(body.replace(/<[^>]+>/g, "").trim()).toBe("");
  });

  it("never freezes on flat bars: Safari keeps the first frame while the app loads (Jason, 2026-12-11)", () => {
    // HTML blocks the compositor can animate, not SVG rects...
    expect(html).not.toMatch(/<svg\b/);
    expect(html).toContain("will-change:transform");
    // ...and the cycle starts half way, where every bar stands full.
    expect(html).toMatch(/animation:b1 2\.2s -1\.1s infinite/);
  });

  it("keeps still for anyone who asks for reduced motion", () => {
    expect(html).toContain("prefers-reduced-motion:reduce");
  });
});
