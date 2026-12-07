import { test, expect, signIn, users } from "./fixtures";

// Aimee's icon and panel (docs/investigations/aimee-panel.md, Steps 1
// and 3), for everyone, in place of the "?".
//
// What the panel promises, as Jason asked for it: on desktop the page
// stays usable beside it; keyboard and screen reader users can get in,
// out and back; on a phone it covers the screen and keeps focus inside.

test.describe("Aimee's panel, desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // The pill (Jason, 2026-12-07): it says "Ask Aimee anything", and one
  // example question sits above it until the panel opens.
  test("the pill invites any question, with an example above it", async ({ page }) => {
    await signIn(page, users.member());
    await page.goto("/plan");
    const launcher = page.getByTestId("corner-launcher");
    await expect(launcher).toContainText("Ask Aimee anything");
    const box = await launcher.boundingBox();
    expect(box?.height).toBe(56);
    const example = page.getByTestId("aimee-example");
    await expect(example).toBeVisible();
    await expect(example).toHaveText(/^\u201c.+\u201d$/);
    await launcher.click();
    await expect(example).toHaveCount(0);
    // Open, the pill is the panel's toggle: the mark alone.
    await expect(launcher).toHaveAttribute("aria-label", "Close Aimee");
    await expect(launcher.getByText("Ask Aimee")).toBeHidden();
  });

  // Asking from the example opens the panel with that question, and
  // closing it hands focus back to the pill (the example is gone by
  // then). Sends one message to the model.
  test("the example asks its question, and closing returns focus to the pill", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page, users.member());
    await page.goto("/plan");
    const example = page.getByTestId("aimee-example");
    const question = ((await example.textContent()) ?? "").replace(/[\u201c\u201d]/g, "");
    await example.click();
    const panel = page.locator('[data-testid="aimee-panel"]');
    await expect(panel.getByTestId("coach-bubble").filter({ hasText: question }).first()).toBeVisible({ timeout: 60_000 });
    // Escape closes the side panel from inside it, as a person would.
    const composer = panel.getByPlaceholder("Ask Aimee…");
    await expect(composer).toBeEnabled({ timeout: 180_000 });
    await composer.click();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden({ timeout: 10_000 });
    await expect(page.getByTestId("corner-launcher")).toBeFocused();
  });

  test("opens beside the page, which stays usable, and Escape hands focus back", async ({ page }) => {
    // A company page: with no company chosen there is no conversation,
    // so nothing for focus to land in.
    await signIn(page, users.member());
    await page.goto("/plan");
    const launcher = page.getByTestId("corner-launcher");
    // "Ask Aimee anything", or with ", 1 waiting for you" when something
    // is in For you (a chat shared with the member, say).
    await expect(launcher).toHaveAttribute("aria-label", /^Ask Aimee anything(, \d+ waiting for you)?$/);

    // The page's own title, measured before and after.
    const pageBefore = await page.getByRole("heading", { level: 1 }).first().boundingBox();
    await launcher.click();
    const panel = page.locator('[data-testid="aimee-panel"]');
    await expect(panel).toBeVisible();
    // A labelled region, not a dialog: nothing hidden from a screen
    // reader, nothing modal.
    await expect(panel).toHaveAttribute("role", "complementary");
    await expect(panel).not.toHaveAttribute("aria-modal", "true");
    await expect(page.getByTestId("drawer-scrim")).toHaveCount(0);
    // Focus lands in the message box once the conversation has loaded.
    await expect(panel.getByPlaceholder("Ask Aimee…")).toBeFocused({ timeout: 30_000 });
    // No "About this page": everything goes through Aimee.
    await expect(panel.getByText("About this page")).toHaveCount(0);
    // It floats over the page (Jason, 2026-09-29): the page keeps its
    // width, and the panel sits over its right-hand edge.
    const box = await panel.boundingBox();
    const pageAfter = await page.getByRole("heading", { level: 1 }).first().boundingBox();
    expect(pageAfter?.x).toBe(pageBefore?.x);
    expect(pageAfter?.width).toBe(pageBefore?.width);
    // Pinned to the window's right edge, over the page.
    const viewport = page.viewportSize()!;
    expect(box && Math.round(box.x + box.width)).toBe(viewport.width);
    const heading = page.getByRole("heading", { level: 1 }).first();
    // And its controls still work with the panel open.
    await heading.click();

    // Escape on the page belongs to the page: the panel stays.
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();

    // Escape inside the panel closes it and hands focus back.
    await panel.getByPlaceholder("Ask Aimee…").focus();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(launcher).toBeFocused();
  });

  test("Ctrl+. opens it", async ({ page }) => {
    await signIn(page, users.admin());
    await page.goto("/admin/companies");
    await page.keyboard.press("Control+Period");
    await expect(page.locator('[data-testid="aimee-panel"]')).toBeVisible();
  });
});

test.describe("Aimee's panel, phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("covers the screen as a dialog and keeps focus inside", async ({ page }) => {
    await signIn(page, users.admin());
    await page.goto("/admin/companies");
    await page.getByTestId("corner-launcher").click();
    const panel = page.locator('[data-testid="aimee-panel"]');
    await expect(panel).toHaveAttribute("role", "dialog");
    await expect(panel).toHaveAttribute("aria-modal", "true");
    // Focus moving into the panel is what a person sees on open, and the
    // same step arms the trap. Tabbing before it lands tested a moment no
    // person can reach: the dialog was drawn, the trap not yet listening,
    // and focus went to the page (2026-11-14).
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-drawer-name="aimee-panel"]')))
      .toBe(true);
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(
        () => !!document.activeElement?.closest('[data-drawer-name="aimee-panel"]')
      );
      expect(inside, `focus left the panel after ${i + 1} Tab(s)`).toBe(true);
    }
  });
});

test.describe("the conversation in the panel", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // Fresh start (Jason, 2026-12-07): a new visit opens a new
  // conversation, a reload carries on with the one the tab was in, and
  // earlier conversations are a link away on the Aimee page. Sends one
  // message to the model.
  test("a new visit starts afresh, a reload carries on, and earlier conversations are linked", async ({ browser }) => {
    test.setTimeout(300_000);
    const visit = () =>
      browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 1440, height: 900 } });
    const openPanel = async (page: import("@playwright/test").Page) => {
      await page.goto("/plan");
      await page.getByTestId("corner-launcher").click();
      const panel = page.locator('[data-testid="aimee-panel"]');
      await expect(panel.getByPlaceholder("Ask Aimee…")).toBeVisible({ timeout: 30_000 });
      return panel;
    };

    // First visit: say something, so this conversation has been used.
    const first = await visit();
    const page = await first.newPage();
    await signIn(page, users.member());
    let panel = await openPanel(page);
    const chat = panel.locator("[data-conversation-id]");
    const used = await chat.getAttribute("data-conversation-id");
    expect(used).toBeTruthy();
    const bubbles = panel.getByTestId("coach-bubble");
    const before = await bubbles.count();
    const composer = panel.getByPlaceholder("Ask Aimee…");
    await composer.fill("Say hello in five words or fewer.");
    await composer.press("Enter");
    await expect(bubbles).toHaveCount(before + 2, { timeout: 180_000 });
    await expect(composer).toBeEnabled({ timeout: 180_000 });

    // Same tab, reloaded: the same conversation.
    await page.reload();
    panel = await openPanel(page);
    await expect(panel.locator("[data-conversation-id]")).toHaveAttribute("data-conversation-id", used!, { timeout: 30_000 });
    await first.close();

    // A new visit: a different conversation, empty, with the link to
    // the earlier ones.
    const second = await visit();
    const again = await second.newPage();
    await signIn(again, users.member());
    const fresh = await openPanel(again);
    await expect(fresh.locator("[data-conversation-id]")).not.toHaveAttribute("data-conversation-id", used!, { timeout: 30_000 });
    await expect(fresh.getByRole("button", { name: "New conversation" })).toHaveCount(0);
    const earlier = fresh.getByRole("link", { name: "Earlier conversations with Aimee" });
    await expect(earlier).toHaveAttribute("href", "/ask-aimee");
    await earlier.click();
    await expect(again).toHaveURL(/\/ask-aimee$/);
    await second.close();
  });

  // Needs 0240 on the database the dev server reads (origin, and the
  // panel's counting table). Sends nothing to the model.
  test("a team member gets Aimee, with this page's help and a conversation", async ({ page }) => {
    await signIn(page, users.member());
    await page.goto("/plan");
    const launcher = page.getByTestId("corner-launcher");
    // "Ask Aimee anything", or with ", 1 waiting for you" when something
    // is in For you (a chat shared with the member, say).
    await expect(launcher).toHaveAttribute("aria-label", /^Ask Aimee anything(, \d+ waiting for you)?$/);
    await launcher.click();
    const panel = page.locator('[data-testid="aimee-panel"]');

    // A new visit (each test is a new browser context) opens a new
    // conversation, or an empty one already waiting: nothing said in it.
    await expect(panel.getByPlaceholder("Ask Aimee…")).toBeVisible({ timeout: 30_000 });

    // Aimee's greeting, and no "About this page".
    await expect(panel.getByText(/Ask me about anything on this page, or anything on your mind\./)).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText("About this page")).toHaveCount(0);

    // The conversation: a composer inside the panel, not the page's.
    const composer = panel.getByPlaceholder("Ask Aimee…");
    await expect(composer).toBeVisible({ timeout: 30_000 });
    // No "New conversation" while this one is empty: it is already new.
    await expect(panel.getByRole("button", { name: "New conversation" })).toHaveCount(0);

    // Moving to another page keeps the panel and its conversation.
    await composer.fill("a draft that should survive navigation");
    // The sidebar's link, not the phone menu's copy of it. Commitments,
    // which a team member's sidebar has with or without the
    // nav-sections switch (AiMS Implementation is not in its Home
    // section there).
    await page.locator('a[href="/commitments"]:visible').first().click();
    await expect(page).toHaveURL(/\/commitments/);
    await expect(panel).toBeVisible();
    await expect(composer).toHaveValue("a draft that should survive navigation");
  });

  test("the corner button stays clear of the panel's Send button", async ({ page }) => {
    await signIn(page, users.member());
    await page.goto("/plan");
    await page.getByTestId("corner-launcher").click();
    const panel = page.locator('[data-testid="aimee-panel"]');
    await expect(panel.getByPlaceholder("Ask Aimee…")).toBeVisible({ timeout: 30_000 });
    const button = await page.getByTestId("corner-launcher").boundingBox();
    const box = await panel.boundingBox();
    expect(button && box && button.x + button.width <= box.x).toBeTruthy();
  });
});
