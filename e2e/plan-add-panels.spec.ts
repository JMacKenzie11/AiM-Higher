import { test, expect, signIn, users, simplifyOn } from "./fixtures";
import type { Page } from "@playwright/test";

// The plan toolbar's adds: on a phone the four hide behind one Add.
//
// That has regressed before, and it is not visible to a unit test: it
// is layout. (The focus area page's own add panels were tested here
// too. That page is the drawer now, 2026-12-05, and its adds open the
// same drawer: plan-add-drawer.spec.ts.)

async function scopeIn(page: Page) {
  await signIn(page, users.admin());
  await page.goto("/admin/companies");
  await page
    .getByTestId("scope-into-company")
    .filter({ hasText: /^Benson Seafood$/ })
    .click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
}

test("the four toolbar adds hide behind one Add on a phone", async ({
  page,
}) => {
  test.skip(simplifyOn("main-action"), "one Add menu at every width under the main-action switch");
  test.setTimeout(240_000);
  await scopeIn(page);

  // 430px, a real phone width. The bug this pins was reported from a
  // device and not caught here, because the media block sat ABOVE the
  // rules it overrides and a media query adds no specificity — the
  // plain `display: flex` won and the buttons never hid.
  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto("/plan");
  const four = page.getByTestId("add-sfa-button");
  const trigger = page.getByRole("button", { name: "Add", exact: true });
  await expect(trigger).toBeVisible({ timeout: 30_000 });

  await expect(four).toBeHidden();
  await trigger.click();
  await expect(four).toBeVisible();
  await trigger.click();
  await expect(four).toBeHidden();

  // Desktop keeps all four and never shows the trigger: there is room
  // for them there, and a menu would only be a click tax.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/plan");
  await expect(four).toBeVisible({ timeout: 30_000 });
  await expect(trigger).toBeHidden();
});

// Its own test, loaded straight at desktop width.
//
// The assertion above lives at the end of a test that starts on a
// phone, and it passed while the trigger was in fact showing for
// every desktop user — the page had been rendered at 430px first.
// Landing on /plan cold at 1280 is the case a person actually has.
test("the mobile Add trigger is not on the desktop toolbar", async ({
  page,
}) => {
  test.skip(simplifyOn("main-action"), "one Add menu at every width under the main-action switch");
  test.setTimeout(240_000);
  await scopeIn(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/plan");
  await expect(page.getByTestId("add-sfa-button")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeHidden();
});

// Under the "main-action" switch (simplification review, change 1) the
// toolbar has one Add menu at every width, and only one Add.
test("one Add menu on the toolbar, on a phone and on a desktop", async ({ page }) => {
  test.skip(!simplifyOn("main-action"), "the main-action switch is off");
  test.setTimeout(240_000);
  await scopeIn(page);
  for (const width of [430, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/plan");
    const menu = page.getByTestId("plan-add-menu");
    await expect(menu).toBeVisible({ timeout: 30_000 });
    // The old phone toggle (named "Add") is gone; the menu is named
    // for what it adds to.
    await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add to the plan" })).toHaveCount(1);
    await menu.click();
    await expect(page.getByRole("menuitem", { name: "Focus area", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});
