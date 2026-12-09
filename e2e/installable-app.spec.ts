import { test, expect, signIn, users } from "./fixtures";

// The installed app (Jason, 2026-12-08; src/lib/pwa, public/sw.js).
//
// What a unit test cannot see: that middleware lets the app's files
// through to a browser with no session, and with a session that is
// otherwise redirected; that opening the app lands each role where it
// lands today; and that the worker handles no page load and keeps
// nothing on the device (2026-12-09: Safari ran it in the page's
// process, and a crash there failed page loads).

test.describe("the installed app", () => {
  test("its files load without a session, and are never redirected", async ({ playwright, baseURL }) => {
    const anon = await playwright.request.newContext({ baseURL, maxRedirects: 0 });
    const sw = await anon.get("/sw.js");
    expect(sw.status()).toBe(200);
    expect(sw.headers()["content-type"]).toMatch(/javascript/);
    expect(sw.headers()["cache-control"]).toMatch(/no-cache/);
    expect(await sw.text()).toContain('addEventListener("push"');

    const manifest = await anon.get("/manifest.webmanifest");
    expect(manifest.status()).toBe(200);
    expect(manifest.headers()["content-type"]).toMatch(/manifest\+json/);
    const m = await manifest.json();
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe(`${baseURL}/?source=app`);

    for (const path of [...m.icons.map((i: { src: string }) => new URL(i.src).pathname)]) {
      const res = await anon.get(path);
      expect(res.status(), path).toBe(200);
    }
    await anon.dispose();
  });

  test("the manifest answers a signed-in person too, rather than routing them", async ({ page }) => {
    await signIn(page, users.portfolio());
    const res = await page.request.get("/manifest.webmanifest", { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect((await res.json()).name).toBeTruthy();
  });

  test("opened signed out, it goes to sign-in, not the landing page", async ({ page }) => {
    await page.goto("/?source=app");
    await expect(page).toHaveURL(/\/sign-in$/);
    // An ordinary visit to / is still the landing page.
    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
  });

  for (const [who, user, home] of [
    ["a team member", users.member, /\/dashboard$/],
    ["a coach", users.guide, /\/hq$/],
    ["a portfolio admin", users.portfolio, /\/portfolio$/],
  ] as const) {
    test(`opened signed in, ${who} lands where they do today`, async ({ page }) => {
      await signIn(page, user());
      await page.goto("/?source=app");
      await expect(page).toHaveURL(home);
    });
  }

  test("the worker is active but keeps nothing, and a load never waits on it", async ({ page }) => {
    await signIn(page, users.member());
    await page.goto("/dashboard");
    // Registered after load. With no fetch handler a browser need not
    // make it the page's controller, so wait for it to be active.
    await page.waitForFunction(
      async () => (await navigator.serviceWorker?.getRegistration())?.active?.state === "activated",
      null,
      { timeout: 20_000 },
    );
    // A page load still reaches the server with the worker active.
    await page.goto("/commitments");
    await expect(page.getByTestId("user-menu-trigger")).toBeVisible();
    // No cache at all: an earlier version's is deleted on activation.
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
  });
});
