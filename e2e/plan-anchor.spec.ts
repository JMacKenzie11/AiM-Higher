import { test, expect, signIn, users, openPlanAdd, openFocusAreaAdd, archiveOpenPlanItem } from "./fixtures";
import type { Page } from "@playwright/test";

// The /plan cascade is linkable BY ROW: `/plan#goal-<id>` lands
// on the goal's row, and landing there opens whatever is
// collapsed above that row before scrolling to it.
//
// The page opens with everything expanded now (2026-12-06: Expand
// all and Collapse all are gone, and nothing is folded on arrival), so
// the anchor's job is to bring the row into view. The goal being
// VISIBLE and IN THE VIEWPORT is the assertion that matters.
//
// The same goal then shows on the Overview, the plan as one tree,
// reached by the Details | Overview switch and kept in the address.
//
// Creates its own rows and archives them again, per docs/e2e.md.

// A CASCADE CARD IS FOUND BY ITS OWN TITLE LINK, NEVER BY hasText.
// Every focus-area card used to carry an "Add goal" form whose parent
// picker listed EVERY focus area by name, so each card's text
// contained every other card's title and `hasText` matched all of
// them: silent while a single one existed, a strict-mode violation
// the moment a second did. The forms are in the drawer now; the rule
// stays.
function sfaCard(page: Page, title: string) {
  return page
    .locator("details[data-sfa-id]")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
}

function goalCard(page: Page, title: string) {
  return page
    .locator("details[data-goal-id]")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
}

// The drawer's Archive, for whichever item is open in it.
async function archiveFromDetail(page: Page) {
  await archiveOpenPlanItem(page);
}

// Rows this spec created are real rows on the clone. A run that dies
// halfway leaves them there, and the next run is the only thing that
// will ever tidy them — so it does, before it makes any of its own.
async function sweepLeftovers(page: Page) {
  for (let i = 0; i < 12; i += 1) {
    await page.goto("/plan");
    const leftover = page
      .getByRole("link", { name: /^E2E anchor (SFA|goal) \d+$/ })
      .first();
    if ((await leftover.count()) === 0) return;
    await leftover.click();
    await archiveFromDetail(page);
  }
  throw new Error("Could not clear E2E anchor leftovers from /plan.");
}

test("a link to a goal's row lands on /plan with the goal in view, and the Overview shows it", async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const sfaTitle = `E2E anchor SFA ${stamp}`;
  const goalTitle = `E2E anchor goal ${stamp}`;

  await signIn(page, users.admin());
  await page.goto("/admin/companies");
  await page
    .getByTestId("scope-into-company")
    .filter({ hasText: /^E2E Fixture Co$/ })
    .click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  await sweepLeftovers(page);

  // Create a focus area.
  const addSfa = await openPlanAdd(page, "sfa");
  await addSfa.getByLabel("Title").fill(sfaTitle);
  await addSfa.getByRole("button", { name: "Add Focus Area", exact: true }).click();
  const sfa = sfaCard(page, sfaTitle);
  await expect(sfa).toBeVisible({ timeout: 30_000 });

  // Create a goal under it.
  const addGoal = await openFocusAreaAdd(page, sfa, "goal");
  await addGoal.getByLabel("Title").fill(goalTitle);
  await addGoal.getByRole("button", { name: "Add goal", exact: true }).click();
  const goal = goalCard(page, goalTitle);
  await expect(goal).toBeVisible({ timeout: 30_000 });
  const goalId = await goal.getAttribute("data-goal-id");
  expect(goalId).toBeTruthy();

  // A link straight to the goal's row lands on it.
  await page.goto(`/plan#goal-${goalId}`);
  const goalLink = page.getByRole("link", { name: goalTitle, exact: true });
  await expect(goalLink).toBeVisible({ timeout: 30_000 });
  await expect(goalLink).toBeInViewport();

  // Overview: the same goal, on the tree, and the choice is in the URL.
  await page.getByTestId("plan-view-overview").click();
  await expect(page).toHaveURL(/[?&]view=overview/, { timeout: 30_000 });
  await expect(page.getByTestId("plan-view-overview")).toHaveAttribute("aria-current", "page");
  // By id, not by name: on the tree a goal's link also holds its
  // "Goal" label and owner, so its name is more than the title.
  await expect(page.locator(`[data-plan-item="goal:${goalId}"]`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("plan-view-details").click();
  await expect(page).not.toHaveURL(/view=overview/, { timeout: 30_000 });

  // Clean up after ourselves.
  await sweepLeftovers(page);
  await expect(
    page.getByRole("link", { name: /^E2E anchor (SFA|goal) \d+$/ }),
  ).toHaveCount(0);
});
