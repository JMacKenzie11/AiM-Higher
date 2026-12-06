import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { simplifyOn } from "../src/lib/ui/simplify";

// Shared helpers. Everything here uses roles, labels or data-testid.
// Never copy text: the wording of this product changes weekly and a
// test that breaks on a reworded button teaches people to ignore the
// suite.

export const SCOPE_COOKIE = "aims_scope_company";

// The company `npm run seed:e2e` creates. Looked up by name rather
// than hardcoded by id, because a dev-clone refresh changes every id.
export const FIXTURE_COMPANY_NAME = "E2E Fixture Co";

function credential(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. These live in .env.local; run \`npm run seed:e2e\` ` +
        "after a dev-clone refresh. See docs/e2e.md."
    );
  }
  return value;
}

export const users = {
  // system_admin, plus a guide assignment to the fixture company.
  admin: () => ({
    email: credential("E2E_ADMIN_EMAIL"),
    password: credential("E2E_ADMIN_PASSWORD"),
  }),
  // team_member inside the fixture company: the least-privileged real
  // user, which is the right one to test ordinary navigation with.
  member: () => ({
    email: credential("E2E_MEMBER_EMAIL"),
    password: credential("E2E_MEMBER_PASSWORD"),
  }),
  // company_admin inside the fixture company. Not a system_admin
  // standing in for one: the stand-in sees more, so it proves
  // nothing about what this role can reach.
  companyAdmin: () => ({
    email: credential("E2E_COMPANY_ADMIN_EMAIL"),
    password: credential("E2E_COMPANY_ADMIN_PASSWORD"),
  }),
  // A team_member who LEADS a function ("E2E Led Function"). The only
  // difference between this account and member() above is the
  // function's lead_id, so any agent one sees and the other does not
  // is the function-lead predicate and nothing else.
  lead: () => ({
    email: credential("E2E_LEAD_EMAIL"),
    password: credential("E2E_LEAD_PASSWORD"),
  }),
  // An aims_guide with no company, assigned to the fixture company.
  guide: () => ({
    email: credential("E2E_GUIDE_EMAIL"),
    password: credential("E2E_GUIDE_PASSWORD"),
  }),
  // A real portfolio_admin: no company, no assignments, instance-wide
  // read and three container writes. Not a system_admin standing in
  // for one — the thing under test is what this role can and cannot
  // do, and a stand-in can do more.
  portfolio: () => ({
    email: credential("E2E_PORTFOLIO_EMAIL"),
    password: credential("E2E_PORTFOLIO_PASSWORD"),
  }),
};

export async function signIn(
  page: Page,
  who: { email: string; password: string }
): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel(/^email$/i).fill(who.email);
  await page.getByLabel(/^password$/i).fill(who.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  // Landing differs by role, so wait for the app rather than a URL:
  // the sidebar only renders once a session resolved.
  await expect(page.getByTestId("user-menu-trigger")).toBeVisible({
    timeout: 30_000,
  });
}

// Opens the user menu, retrying the click.
//
// Not defensive padding: the menu is a client component and the click
// can land before React attaches its handler, in which case nothing
// happens and the test waits 30s for an element that will never
// appear. Measured — this was a real flake on the second full run.
// Playwright's actionability checks cover "is it clickable", not "is
// it hydrated", so the retry is the honest fix.
export async function openUserMenu(page: Page): Promise<void> {
  const trigger = page.getByTestId("user-menu-trigger");
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    await trigger.click();
    await expect(page.getByRole("menu")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

// Opens a row's overflow menu and returns it, retrying the click for
// the same reason openUserMenu does: the menu is a client component
// and the click can land before React attaches its handler. Rows
// rendered by a fresh server-action revalidation are the worst case,
// because the click follows the re-render by milliseconds.
//
// The menu is portalled to document.body, so it is looked up on the
// page rather than inside the row. Only one can be open at a time,
// which is what makes a page-level lookup unambiguous.
//
// Returns the menu so callers select items on it instead of on the
// row, and ALSO asserts the menu is not clipped. That assertion is
// the point: a previous version of this helper waited on the row and
// passed while the menu was cut off by an ancestor's overflow, since
// toBeVisible() is true for a clipped-but-painted element.
export async function openRowMenu(
  row: Locator,
  // The Agent Hub's rows label their trigger "Actions for <agent>"
  // rather than "More actions", because it is a named button rather
  // than a three-dot circle. Same menu underneath, same clipping
  // assertion, so the helper takes the name instead of growing a
  // second copy.
  triggerName: RegExp = /more actions/i
): Promise<Locator> {
  const page = row.page();
  const trigger = row.getByRole("button", { name: triggerName });
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  const menu = page.getByRole("menu");
  await expect(async () => {
    await trigger.click();
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expectMenuNotClipped(menu);
  return menu;
}

// Open a row's menu and pick one of its items.
//
// Every Agent Hub action moved behind a menu, so a spec that used to
// click "Config" on the row now opens the menu first. One helper so
// that stays one edit if it moves again.
export async function chooseRowAction(
  row: Locator,
  item: RegExp,
  triggerName: RegExp = /^actions for /i
): Promise<void> {
  const menu = await openRowMenu(row, triggerName);
  await menu.getByRole("menuitem", { name: item }).click();
}

// Fails if any part of the menu is covered or clipped away.
//
// Hit-tests the centre of the LAST item, which is the one an overflow
// ancestor eats first. document.elementFromPoint reports what is
// actually painted at that coordinate, so a clipped item resolves to
// whatever is behind it rather than to the menu. toBeVisible() cannot
// see this, and did not: it passed on a menu that was visibly cut in
// half on /admin/dashboard.
export async function expectMenuNotClipped(menu: Locator): Promise<void> {
  const items = menu.getByRole("menuitem");
  const count = await items.count();
  expect(count, "menu rendered with no items").toBeGreaterThan(0);
  const last = items.nth(count - 1);
  const box = await last.boundingBox();
  expect(box, "last menu item had no layout box").not.toBeNull();
  const hit = await menu.page().evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return {
        insideMenu: Boolean(el?.closest('[role="menu"]')),
        actual: el ? `${el.tagName.toLowerCase()}.${el.className}` : "nothing",
      };
    },
    { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
  );
  expect(
    hit.insideMenu,
    `the last menu item is clipped or covered: the point where it should ` +
      `be painted resolves to ${hit.actual}`
  ).toBe(true);
}

// The raw cookie value, `<profileId>:<companyId>` since 2026-09-14.
// Specs that only care whether a scope exists use this; specs that
// care WHICH company use scopedCompanyId below.
export async function scopeCookie(page: Page): Promise<string | null> {
  const cookies = await page.context().cookies();
  const hit = cookies.find((c) => c.name === SCOPE_COOKIE);
  return hit && hit.value.length > 0 ? hit.value : null;
}

// The company the scope cookie points at, with the profile binding
// stripped. Null when there is no cookie, or when it is unbound —
// which is the same answer the app gives, deliberately.
export async function scopedCompanyId(page: Page): Promise<string | null> {
  const raw = await scopeCookie(page);
  if (!raw) return null;
  // DECODE FIRST. The cookie is stored as `<profileId>:<companyId>`
  // and the colon is percent-encoded on the wire, so what Playwright
  // hands back is `…%3A…`. Next decodes it before the app ever sees
  // it; page.context().cookies() does not.
  //
  // Without this, indexOf(":") finds nothing, the helper answers null,
  // and every test asserting "scoped into THIS company" fails with
  // `Expected: <uuid>  Received: null` — which reads as "the scope
  // cookie was never written" when it was written correctly. Two
  // scope-in tests and two portfolio tests had been red on it,
  // unnoticed because e2e is outside CI.
  const decoded = decodeURIComponent(raw);
  const at = decoded.indexOf(":");
  return at > 0 ? decoded.slice(at + 1) : null;
}

// The fixture company's id, read from a scope-in control rather than
// from the database, so the specs need no service key of their own.
export async function fixtureCompanyId(page: Page): Promise<string> {
  const button = page.getByTestId("scope-into-company").first();
  await expect(button).toBeVisible({ timeout: 30_000 });
  const id = await button.getAttribute("data-company-id");
  if (!id) throw new Error("scope-into-company button carried no company id");
  return id;
}

// Review and publish checks the prompt against the AiMS coaching
// principles before Publish can go (0256): a model call, so it can take
// a few seconds. Waits for it, and gives a reason when it warns, which a
// test agent's prompt may well do. Returns whether it warned.
export async function settlePrinciplesCheck(drawer: Locator): Promise<boolean> {
  const check = drawer.getByTestId("agent-config-principles");
  await expect(check).toBeVisible({ timeout: 15_000 });
  await expect(check.getByText(/Checking the prompt/)).toHaveCount(0, { timeout: 90_000 });
  const reason = check.getByLabel("Why publish with these warnings?");
  if ((await reason.count()) === 0) return false;
  await reason.fill("e2e: publishing the test agent as written");
  return true;
}

export { expect };
export const test = base;

// The /plan toolbar's add controls. Each opens the work drawer
// (2026-12-05): a focus area, goal or priority on the plan's own form,
// a commitment on the drawer's New commitment panel.
//
// Returns the FORM's scope for the first three (the drawer wraps it in
// add-<which>-form) and the drawer's panel for a commitment.
export async function openPlanAdd(
  page: Page,
  which: "sfa" | "goal" | "priority" | "commitment"
): Promise<Locator> {
  if (simplifyOn("main-action")) {
    // One Add menu instead of four buttons (simplification review,
    // change 1): the item names drop the "Add".
    const item = { sfa: "Focus area", goal: "Goal", priority: "Quarterly priority", commitment: "Commitment" }[which];
    await page.getByTestId("plan-add-menu").click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  } else {
    await page.getByTestId(`add-${which}-button`).click();
  }
  const panel = page.getByTestId("drawer-panel");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  if (which === "commitment") {
    await expect(panel.getByRole("heading", { name: "New commitment" })).toBeVisible({ timeout: 30_000 });
    return panel;
  }
  const form = panel.getByTestId(`add-${which}-form`);
  await expect(form).toBeVisible({ timeout: 30_000 });
  return form;
}

// A focus area card's Add, in the card's navy band (SfaAddMenu). It
// opens the work drawer on a new goal or priority under that focus
// area. Returns the form's scope. `card` is the focus area's <details>.
export async function openFocusAreaAdd(
  page: Page,
  card: Locator,
  which: "goal" | "priority"
): Promise<Locator> {
  await card.getByTestId("sfa-add-menu").click();
  await page
    .getByRole("menuitem", { name: which === "goal" ? "Goal" : "Quarterly priority", exact: true })
    .click();
  const form = page.getByTestId("drawer-panel").getByTestId(`add-${which}-form`);
  await expect(form.getByLabel("Title")).toBeVisible({ timeout: 15_000 });
  return form;
}

// A focus area, goal or priority, opened from its title on /plan: the
// work drawer, over the plan (2026-12-05). Returns the drawer's panel.
export async function openPlanItem(page: Page, title: string): Promise<Locator> {
  await page.getByRole("link", { name: title, exact: true }).first().click();
  const panel = page.getByTestId("drawer-panel");
  await expect(panel.getByRole("heading", { name: title })).toBeVisible({ timeout: 30_000 });
  return panel;
}

// Archives the focus area, goal or priority open in the drawer: its
// Archive, then the confirmation's. The drawer closes when it is done.
export async function archiveOpenPlanItem(page: Page): Promise<void> {
  const panel = page.getByTestId("drawer-panel");
  await panel.getByRole("button", { name: "Archive", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: /^Archive "/ });
  await expect(confirm).toBeVisible({ timeout: 10_000 });
  await confirm.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(panel).toBeHidden({ timeout: 30_000 });
}

// The simplification switches, as the app under test reads them
// (src/lib/ui/simplify.ts). The value comes from .env.local, loaded by
// playwright.config.ts, so a spec tests whichever UI the server shows.
export { simplifyOn };
