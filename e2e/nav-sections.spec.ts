import { test, expect, signIn, users, simplifyOn } from "./fixtures";

// The sidebar's sections under the "nav-sections" switch
// (simplification review, change 4). Read-only.
test.describe("sidebar sections", () => {
  test.skip(!simplifyOn("nav-sections"), "the nav-sections switch is off");

  test("a team member sees every page under its section, and no section tabs in the header", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, users.member());
    await page.goto("/issues");
    const nav = page.getByRole("navigation", { name: "Primary" }).first();
    // Every page one click away: the sections are headings, not doors.
    for (const name of ["Home", "Commitments", "Issues", "Goals & Priorities", "Functional Chart", "People"]) {
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible({ timeout: 30_000 });
    }
    await expect(nav.getByRole("link", { name: "Functional Commitments" })).toHaveCount(0);
    // The left nav lists every page, so the header has no tabs
    // (Jason, 2026-11-29).
    await expect(page.getByRole("navigation", { name: "Work pages" })).toHaveCount(0);
  });

  for (const [label, who] of [["a team member", () => users.member()], ["a company admin", () => users.companyAdmin()]] as const) {
    test(`Ask Aimee is not in the sidebar or the account menu, for ${label}`, async ({ page }) => {
      test.setTimeout(120_000);
      await signIn(page, who());
      const nav = page.getByRole("navigation", { name: "Primary" }).first();
      await expect(nav.getByRole("link", { name: "Commitments", exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(nav.getByRole("link", { name: "Ask Aimee", exact: true })).toHaveCount(0);
      await page.getByTestId("user-menu-trigger").click();
      await expect(page.getByRole("menuitem", { name: "Ask Aimee" })).toHaveCount(0);
    });
  }

  test("a company admin's Home is one link, with no AiMS Implementation", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, users.companyAdmin());
    const nav = page.getByRole("navigation", { name: "Primary" }).first();
    await expect(nav.getByRole("link", { name: "Home", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(nav.getByRole("link", { name: "AiMS Implementation", exact: true })).toHaveCount(0);
  });
});
