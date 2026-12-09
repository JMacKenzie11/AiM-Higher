import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

let host = "promiseone.aims-hq.com";
let proto: string | null = "https";
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ host, ...(proto ? { "x-forwarded-proto": proto } : {}) }),
}));

import { GET } from "@/app/manifest.webmanifest/route";
import { APP_COLOURS } from "./colours.generated";

async function manifest() {
  const res = await GET();
  expect(res.headers.get("content-type")).toBe("application/manifest+json");
  return res.json();
}

beforeEach(() => {
  host = "promiseone.aims-hq.com";
  proto = "https";
});

describe("the installed app's manifest", () => {
  it("points at the host that asked, so an app installed from an instance opens that instance", async () => {
    const m = await manifest();
    expect(m.id).toBe("https://promiseone.aims-hq.com/");
    expect(m.scope).toBe("https://promiseone.aims-hq.com/");
    expect(m.start_url).toBe("https://promiseone.aims-hq.com/?source=app");
    for (const icon of m.icons) expect(icon.src.startsWith("https://promiseone.aims-hq.com/icons/")).toBe(true);

    host = "aims-hq.com";
    const primary = await manifest();
    expect(primary.start_url).toBe("https://aims-hq.com/?source=app");
  });

  it("is AiMS-HQ, standalone, in the navy, with the three icons a browser needs", async () => {
    const m = await manifest();
    expect(m).toMatchObject({
      name: "AiMS-HQ",
      short_name: "AiMS-HQ",
      display: "standalone",
      theme_color: APP_COLOURS.aims.navy,
      background_color: APP_COLOURS.aims.navy,
    });
    expect(m.icons.map((i: { src: string; sizes: string; purpose: string }) => [i.src.replace(/^.*\/icons\//, ""), i.sizes, i.purpose])).toEqual([
      ["aims-192.png", "192x192", "any"],
      ["aims-512.png", "512x512", "any"],
      ["aims-maskable-512.png", "512x512", "maskable"],
    ]);
  });



  it("keeps plain http on a local dev host", async () => {
    host = "localhost:3200";
    proto = null;
    expect((await manifest()).start_url).toBe("http://localhost:3200/?source=app");
  });
});
