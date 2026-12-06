import { test, expect, signIn, users, openPlanAdd, openFocusAreaAdd, archiveOpenPlanItem } from "./fixtures";
import type { Page } from "@playwright/test";

// THE PLAN IN THE DRAWER, AND THE ACTION PLAN UNDER EACH PRIORITY
// (Jason, 2026-12-05).
//
// Walks what a person does: a priority's "No open commitments" opens
// its action plan, Add a commitment opens the drawer pinned to that
// priority, the row then reads "1 open commitment" and lists it. The
// priority opens in the drawer with its whole action plan, a
// commitment opened from there has the way back, and the old
// /plan/priority/<id> address lands on the same drawer. Then the same
// action plan at phone width, where the prototype squeezed the
// commitment's text into a column one word wide.
//
// Creates its own rows and archives them again, per docs/e2e.md, and
// sweeps anything an earlier run left behind before it starts.

const PREFIX = "E2E drawer ";

function sfaCard(page: Page, title: string) {
  return page
    .locator("details[data-sfa-id]")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
}

function priorityRow(page: Page, title: string) {
  return page
    .getByTestId("plan-priority-row")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
}

async function sweep(page: Page) {
  for (let i = 0; i < 12; i += 1) {
    await page.goto("/plan");
    const leftover = page.getByRole("link", { name: new RegExp(`^${PREFIX}`) }).first();
    if ((await leftover.count()) === 0) return;
    await leftover.click();
    await archiveOpenPlanItem(page);
  }
}

async function sweepCommitments(page: Page) {
  for (let i = 0; i < 12; i += 1) {
    await page.goto("/commitments");
    const rows = page.getByTestId("commitment-row").filter({ hasText: new RegExp(`${PREFIX}commitment`) });
    const before = await rows.count();
    if (before === 0) return;
    await rows.first().getByRole("button", { name: /Delete this commitment/i }).click();
    await expect(rows).toHaveCount(before - 1, { timeout: 30_000 });
  }
}

test("a priority's action plan, on the plan and in its drawer", async ({ page }) => {
  test.setTimeout(300_000);
  const stamp = Date.now();
  const faTitle = `${PREFIX}fa ${stamp}`;
  const priTitle = `${PREFIX}priority ${stamp}`;
  const commitment = `${PREFIX}commitment ${stamp}`;

  await signIn(page, users.admin());
  await page.goto("/admin/companies");
  await page.getByTestId("scope-into-company").filter({ hasText: /^E2E Fixture Co$/ }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  await sweepCommitments(page);
  await sweep(page);

  // ---- A focus area with a priority under it -----------------
  const addSfa = await openPlanAdd(page, "sfa");
  await addSfa.getByLabel("Title").fill(faTitle);
  await addSfa.getByRole("button", { name: "Add Focus Area", exact: true }).click();
  const fa = sfaCard(page, faTitle);
  await expect(fa).toBeVisible({ timeout: 30_000 });
  // The add closed the drawer: the plan is back in front.
  await expect(page.getByTestId("drawer-panel")).toBeHidden({ timeout: 30_000 });

  const addPriority = await openFocusAreaAdd(page, fa, "priority");
  await addPriority.getByLabel("Title").fill(priTitle);
  await addPriority.getByRole("button", { name: /Add quarterly priority/i }).click();
  const row = priorityRow(page, priTitle);
  await expect(row).toBeVisible({ timeout: 30_000 });

  // ---- The action plan, closed, opens under the row ----------
  const toggle = row.locator("summary", { hasText: "No open commitments" });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await row.getByTestId("priority-add-commitment").click();

  const drawer = page.getByTestId("drawer-panel");
  await expect(drawer.getByRole("heading", { name: "New commitment" })).toBeVisible({ timeout: 30_000 });
  // Pinned to the priority it was opened from: no Linked to picker.
  await expect(drawer.getByLabel("Linked to")).toHaveCount(0);
  await drawer.getByLabel("New commitment").fill(commitment);
  await drawer.getByRole("button", { name: "Add commitment", exact: true }).click();
  // Wait for the add to land: closing while it is still saving rightly
  // asks about the unsaved text.
  await expect(drawer.getByText("Added. Add another, or close.")).toBeVisible({ timeout: 30_000 });
  await drawer.getByRole("button", { name: "Close" }).first().click();
  await expect(drawer).toBeHidden({ timeout: 30_000 });

  await expect(row.locator("summary", { hasText: "1 open commitment" })).toBeVisible({ timeout: 30_000 });
  const onPlan = row.getByTestId("commitment-row").filter({ hasText: commitment });
  if (!(await onPlan.isVisible())) await row.locator("summary").click();
  await expect(onPlan).toBeVisible({ timeout: 30_000 });

  // ---- The priority, in the drawer, with its action plan -----
  await row.getByRole("link", { name: priTitle, exact: true }).click();
  await expect(drawer.getByRole("heading", { name: priTitle })).toBeVisible({ timeout: 30_000 });
  await expect(drawer.getByRole("heading", { name: "Action plan" })).toBeVisible();
  const inDrawer = drawer.getByTestId("commitment-row").filter({ hasText: commitment });
  await expect(inDrawer).toBeVisible();

  // ---- A commitment from there, and back ---------------------
  await inDrawer.getByRole("button", { name: commitment }).click();
  await expect(drawer.getByRole("heading", { name: commitment })).toBeVisible({ timeout: 30_000 });
  await drawer.getByRole("button", { name: /Back to the quarterly priority/ }).click();
  await expect(drawer.getByRole("heading", { name: priTitle })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden({ timeout: 15_000 });

  // ---- The old address opens the same drawer -----------------
  const ref = await row.getByRole("link", { name: priTitle, exact: true }).getAttribute("data-plan-item");
  const id = ref!.replace(/^priority:/, "");
  await page.goto(`/plan/priority/${id}`);
  await expect(page).toHaveURL(/\/plan(\?|$)/, { timeout: 30_000 });
  await expect(drawer.getByRole("heading", { name: priTitle })).toBeVisible({ timeout: 30_000 });
  // ?open= comes off once it has opened, so a refresh does not reopen it.
  await expect.poll(() => new URL(page.url()).searchParams.get("open")).toBeNull();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden({ timeout: 15_000 });

  // ---- At phone width -----------------------------------------
  await page.setViewportSize({ width: 393, height: 852 });
  await page.reload();
  const phoneRow = priorityRow(page, priTitle);
  await phoneRow.locator("summary", { hasText: "1 open commitment" }).click();
  const text = phoneRow.getByTestId("commitment-row").filter({ hasText: commitment }).getByRole("button", { name: commitment });
  await expect(text).toBeVisible({ timeout: 30_000 });
  // The text keeps a usable width: the prototype gave it one word.
  expect((await text.boundingBox())!.width).toBeGreaterThan(150);
  const { w, v } = (await page.evaluate(
    "({w: document.documentElement.scrollWidth, v: document.documentElement.clientWidth})"
  )) as { w: number; v: number };
  expect(w, "the page scrolls sideways").toBeLessThanOrEqual(v);
  await page.setViewportSize({ width: 1280, height: 900 });

  // ---- Clean up ----------------------------------------------
  await sweepCommitments(page);
  await sweep(page);
  await expect(page.getByRole("link", { name: new RegExp(`^${PREFIX}`) })).toHaveCount(0);
});
