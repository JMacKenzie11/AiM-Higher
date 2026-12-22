import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resolveVideoThumbnail } from "./video-thumbnail";

// A video set to embed only on named domains answers an oEmbed request
// that names no site with domain_status_code 403 and no thumbnail_url.
// The fake below behaves like Vimeo does for one: a thumbnail only when
// the Referer is on aims-hq.com. Measured against a real video, 2026-12-22.
const SHARE = "https://vimeo.com/1257332792/580b7c03f6";
const THUMB = "https://i.vimeocdn.com/video/2240784571-ca145ec786bde95f2424-d_1280";

function fakeVimeo() {
  return vi.fn(async (_url: URL, init?: RequestInit) => {
    const referer = new Headers(init?.headers).get("referer") ?? "";
    const allowed = /^https:\/\/([a-z0-9-]+\.)?aims-hq\.com\//.test(referer);
    return new Response(JSON.stringify(allowed ? { thumbnail_url: THUMB, domain_status_code: 200 } : { domain_status_code: 403 }), { status: 200 });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("resolveVideoThumbnail", () => {
  it("gets the thumbnail of a video restricted to our domain", async () => {
    const fetchMock = fakeVimeo();
    vi.stubGlobal("fetch", fetchMock);
    expect(await resolveVideoThumbnail(SHARE)).toBe(THUMB);
    const init = fetchMock.mock.calls[0][1];
    expect(new Headers(init?.headers).get("referer")).toBe("https://aims-hq.com/");
  });

  it("asks for a large one", async () => {
    const fetchMock = fakeVimeo();
    vi.stubGlobal("fetch", fetchMock);
    await resolveVideoThumbnail(SHARE);
    expect(String(fetchMock.mock.calls[0][0])).toContain("width=1280");
  });

  it("is null, and says why, when Vimeo gives no thumbnail", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ domain_status_code: 403 }), { status: 200 })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await resolveVideoThumbnail(SHARE)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("domain_status_code 403"));
    warn.mockRestore();
  });

  it("only ever returns a Vimeo CDN address", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ thumbnail_url: "https://evil.example/x.jpg" }), { status: 200 })));
    expect(await resolveVideoThumbnail(SHARE)).toBeNull();
  });
});
