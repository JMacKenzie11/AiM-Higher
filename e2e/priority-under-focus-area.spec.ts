import { test, expect, signIn, users, openPlanAdd, openFocusAreaAdd, archiveOpenPlanItem } from "./fixtures";
import type { Page } from "@playwright/test";

// A quarterly priority hanging straight off a focus area, walked
// end to end (migration 0209).
//
// The unit tests pin the RULES — one parent, both columns written,
// where each row buckets. This walks the thing a person actually
// does, across the four surfaces the change touches: the grouped
// parent picker, the cascade, the priority's drawer, and the focus
// area's drawer. It is the only test that would have caught a picker whose
// option values the server action cannot parse, because every layer
// of that is green in isolation.
//
// Creates its own rows and archives them again, per docs/e2e.md,
// and sweeps anything an earlier run left behind before it starts.

// A CASCADE CARD IS FOUND BY ITS OWN TITLE LINK, NEVER BY hasText:
// every focus-area card carries an add form whose parent picker
// lists EVERY focus area by name, so each card's text contains every
// other card's title. See e2e/plan-anchor.spec.ts, where that cost
// an afternoon.

function sfaCard(page: Page, title: string) {
  return page
    .locator("details[data-sfa-id]")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
}

// The drawer's Archive, for whichever item is open in it.
async function archiveFromDetail(page: Page) {
  await archiveOpenPlanItem(page);
}

async function sweep(page: Page) {
  for (let i = 0; i < 12; i += 1) {
    await page.goto("/plan");
    const leftover = page
      .getByRole("link", { name: /^E2E walk / })
      .first();
    if ((await leftover.count()) === 0) return;
    await leftover.click();
    await archiveFromDetail(page);
  }
}

test("a priority under a focus area, end to end", async ({ page }) => {
  test.setTimeout(240_000);
  const stamp = Date.now();
  const faTitle = `E2E walk fa ${stamp}`;
  const goalTitle = `E2E walk goal ${stamp}`;
  const priTitle = `E2E walk priority ${stamp}`;

  await signIn(page, users.admin());
  await page.goto("/admin/companies");
  await page
    .getByTestId("scope-into-company")
    .filter({ hasText: /^E2E Fixture Co$/ })
    .click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  await sweep(page);

  // ---- Focus area -------------------------------------------
  const addSfa = await openPlanAdd(page, "sfa");
  await addSfa.getByLabel("Title").fill(faTitle);
  await addSfa.getByRole("button", { name: "Add Focus Area", exact: true }).click();
  const fa = sfaCard(page, faTitle);
  await expect(fa).toBeVisible({ timeout: 30_000 });

  // ---- A goal under it, so the focus area holds BOTH -----------
  // Goals and direct priorities are peers, and "both at once" is the
  // normal case rather than an edge — a focus area may hold either
  // or both.
  const addGoal = await openFocusAreaAdd(page, fa, "goal");
  await addGoal.getByLabel("Title").fill(goalTitle);
  await addGoal.getByRole("button", { name: "Add goal", exact: true }).click();
  await expect(
    fa.getByRole("link", { name: goalTitle, exact: true })
  ).toBeVisible({ timeout: 30_000 });

  // ---- The grouped parent picker on the toolbar panel --------
  const addPriorityToolbar = await openPlanAdd(page, "priority");
  const parentPicker = addPriorityToolbar.getByLabel("Parent");
  await expect(parentPicker).toBeVisible();
  // Both levels, grouped, in one control.
  const groups = await parentPicker
    .locator("optgroup")
    .evaluateAll((els) => els.map((e) => e.getAttribute("label")));
  expect(groups).toEqual(["Goals", "Focus areas"]);

  // The option's VALUE is the wire form the server action parses.
  // If these two ever disagree the screen looks right and the row is
  // wrong, so assert the shape rather than trusting the label.
  const faOption = await parentPicker
    .locator(`optgroup[label="Focus areas"] option`)
    .filter({ hasText: faTitle })
    .getAttribute("value");
  expect(faOption).toMatch(/^sfa:[0-9a-f-]{36}$/);
  // Shut the drawer again before touching the cascade underneath it:
  // it is modal, with a scrim over the page.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("drawer-panel")).toBeHidden({
    timeout: 15_000,
  });

  // ---- Add a priority straight under the focus area ----------
  const addPriority = await openFocusAreaAdd(page, fa, "priority");
  await addPriority.getByLabel("Title").fill(priTitle);
  // The parent is implied by where we clicked, so there is no picker.
  await expect(addPriority.getByLabel("Parent")).toHaveCount(0);
  await addPriority.getByRole("button", { name: /Add quarterly priority/i }).click();

  const priLink = page.getByRole("link", { name: priTitle, exact: true });
  await expect(priLink).toBeVisible({ timeout: 30_000 });

  // It renders INSIDE the focus area card, and NOT in the standalone
  // section at the bottom.
  await expect(fa.getByRole("link", { name: priTitle, exact: true })).toHaveCount(1);
  const standalone = page
    .getByRole("region", { name: /Standalone/i })
    .getByRole("link", { name: priTitle, exact: true });
  await expect(standalone).toHaveCount(0);

  // ---- No duplicate ids on a page full of add forms ----------
  // /plan renders these forms many times over: once in the toolbar,
  // once per focus area, once per goal. Fixed field ids put several
  // elements with the same id in one document — invalid HTML, and it
  // breaks the thing the id is for, because <label htmlFor> resolves
  // to the FIRST match and clicking a field's label focuses another
  // form's field. `useId` scopes them; this is the assertion that
  // says so out loud.
  const duplicateIds = await page.evaluate(() => {
    const seen = new Map<string, number>();
    for (const el of Array.from(document.querySelectorAll("[id]"))) {
      seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
    }
    return [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
  });
  expect(duplicateIds).toEqual([]);

  // ---- The priority, in the drawer --------------------------
  await priLink.click();
  const drawer = page.getByTestId("drawer-panel");
  await expect(drawer.getByRole("heading", { name: priTitle })).toBeVisible({ timeout: 30_000 });
  const toFocusArea = drawer.getByRole("button", { name: `Focus area: ${faTitle}` });
  await expect(toFocusArea).toBeVisible();

  // ---- Its focus area, from there, with the way back ---------
  await toFocusArea.click();
  await expect(drawer.getByRole("heading", { name: faTitle })).toBeVisible({ timeout: 30_000 });
  await expect(drawer.getByRole("heading", { name: "Goals and priorities" })).toBeVisible();
  // Both peers listed, each named by its level.
  await expect(drawer.getByRole("button", { name: new RegExp(priTitle) })).toBeVisible();
  await expect(drawer.getByRole("button", { name: new RegExp(goalTitle) })).toBeVisible();
  await drawer.getByRole("button", { name: /Back to the quarterly priority/ }).click();
  await expect(drawer.getByRole("heading", { name: priTitle })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden({ timeout: 15_000 });

  // ---- Clean up ----------------------------------------------
  await priLink.click();
  await archiveFromDetail(page);
  await sweep(page);
  await expect(page.getByRole("link", { name: /^E2E walk / })).toHaveCount(0);
});
