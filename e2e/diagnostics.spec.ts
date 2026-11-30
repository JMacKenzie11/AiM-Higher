import { test, expect, signIn, users } from "./fixtures";

// Clients, end to end, as the system admin (0294; the diagnostic
// engagement removed, Jason 2026-11-30): /diagnostics opens on Clients;
// add a client, add a task to automate in one line and move it to
// Building in its drawer (0334), then archive the client, since nothing
// here is ever deleted.
//
// The client's name is unique per run so a failed run leaves nothing
// the next one trips on.

test.describe("Clients", () => {
  test("a client and a task to automate", async ({ page }) => {
    test.setTimeout(120_000);
    const name = `E2E Client ${Date.now()}`;

    await signIn(page, users.admin());
    await page.goto("/diagnostics");
    await expect(page).toHaveURL(/\/diagnostics\/clients$/, { timeout: 15_000 });
    await expect(page.getByRole("link", { name: "Bots" })).toBeVisible();

    // ---- the client ----
    await page.getByRole("button", { name: "Add a client" }).click();
    const drawer = page.getByTestId("drawer-panel");
    await drawer.getByLabel("Business name").fill(name);
    await drawer.getByLabel("Owner", { exact: true }).fill("Pat Moreau");
    await drawer.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/diagnostics\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start a diagnostic" })).toHaveCount(0);

    // ---- what we're automating (0334) ----
    const tasks = page.getByRole("region", { name: "What we’re automating" });
    await tasks.getByLabel("Task", { exact: true }).fill("Quote first draft");
    await tasks.getByLabel("Hours saved a week").fill("6");
    await tasks.getByRole("button", { name: "Add", exact: true }).click();
    await tasks.getByRole("button", { name: /^Quote first draft/ }).click();
    const taskDrawer = page.getByTestId("drawer-panel");
    await taskDrawer.getByLabel("Status").selectOption("building");
    await taskDrawer.getByRole("button", { name: "Save" }).click();
    await expect(tasks.getByRole("listitem").filter({ hasText: "Quote first draft" }).getByText("Building", { exact: true })).toBeVisible({ timeout: 15_000 });

    // ---- tidy ----
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByRole("button", { name: "Restore" })).toBeVisible({ timeout: 15_000 });
  });

  test("a team member is turned away", async ({ page }) => {
    await signIn(page, users.member());
    await page.goto("/diagnostics");
    await expect(page).not.toHaveURL(/\/diagnostics/);
  });
});
