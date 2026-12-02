import { createClient } from "@supabase/supabase-js";
import { test, expect, signIn, users } from "./fixtures";

// A client bot (0308, tasks in 0334), end to end as the
// system admin: add a deployed task, add a bot that does it (the first
// Save refused for a bad rate, the second updating the same bot rather
// than adding another), and see it Running well. A failed run (written
// on the dev clone with the service key, standing in for
// record_bot_run, which needs an outside assistant's token) turns it to
// Needs attention with its reason, on the client's page and on Bots.
// Then remove the bot and archive the client.

function devAdmin() {
  const url = process.env.LOCAL_INSTANCE_SUPABASE_URL;
  const key = process.env.LOCAL_INSTANCE_SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("LOCAL_INSTANCE_SUPABASE_* needed; see docs/e2e.md.");
  return createClient(url, key, { auth: { persistSession: false } });
}

test.describe("Diagnostic bots", () => {
  test("a bot on a task, a failed run, and every client's bots", async ({ page }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    const clientName = `E2E Bot Client ${stamp}`;
    const code = `e2e-bot-${stamp}`;
    const botName = `E2E bot ${stamp}`;

    await signIn(page, users.admin());
    await page.goto("/diagnostics/clients");
    await page.getByRole("button", { name: "Add a client" }).click();
    const drawer = page.getByTestId("drawer-panel");
    await drawer.getByLabel("Business name").fill(clientName);
    await drawer.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/diagnostics\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    // ---- a deployed task ----
    const tasks = page.getByRole("region", { name: "What we’re automating" });
    await tasks.getByLabel("Task", { exact: true }).fill("Invoice matching");
    await tasks.getByLabel("Hours saved a week").fill("5");
    await tasks.getByLabel("Status").selectOption("deployed");
    await tasks.getByRole("button", { name: "Add", exact: true }).click();
    const task = tasks.getByRole("listitem").filter({ hasText: "Invoice matching" });
    await expect(task.getByText("Deployed", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(task.getByText("No bot yet")).toBeVisible();

    // ---- a bot that does it ----
    const bots = page.getByRole("region", { name: "Bots" });
    await bots.getByRole("button", { name: "Add a bot" }).click();
    const add = page.getByTestId("drawer-panel");
    await add.getByLabel("Bot name").fill(botName);
    await add.getByLabel("Bot code").fill(code);
    await add.getByLabel("Should run at least once every").selectOption("day");
    await add.getByLabel("Dollars per hour saved").fill("forty");
    await add.getByLabel("Invoice matching").check();
    await add.getByRole("button", { name: "Save" }).click();
    await expect(add.getByRole("alert")).toContainText("The hourly rate should be a number", { timeout: 15_000 });
    await add.getByLabel("Dollars per hour saved").fill("$45");
    await add.getByRole("button", { name: "Save" }).click();
    const row = bots.getByRole("row").filter({ hasText: code });
    await expect(row.getByText("Running well", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(row).toHaveCount(1);
    await expect(row.getByText("$45 CAD/h")).toBeVisible();
    await expect(row.getByText("Invoice matching")).toBeVisible();
    await expect(task.getByText(botName)).toBeVisible();

    // ---- a failed run, as a bot would report it ----
    const admin = devAdmin();
    const { data: bot } = await admin.from("diagnostic_bots").select("id").eq("code", code).single();
    await admin.from("diagnostic_bot_runs").insert({ bot_id: bot!.id, result: "failed", items: 0, note: "E2E CRM did not respond" });
    await page.reload();
    await expect(row.getByText("Needs attention", { exact: true })).toBeVisible({ timeout: 15_000 });
    await row.getByRole("button", { name: botName }).click();
    await expect(page.getByTestId("drawer-panel").getByText("Failed: E2E CRM did not respond", { exact: true })).toBeVisible();
    await page.getByTestId("drawer-panel").getByRole("button", { name: "Cancel" }).click();

    // ---- every client's bots ----
    await page.goto("/diagnostics/bots");
    await expect(page.getByRole("heading", { level: 1, name: "Bots" })).toBeVisible({ timeout: 15_000 });
    const listed = page.getByRole("row").filter({ hasText: clientName });
    await expect(listed.getByText("Needs attention", { exact: true })).toBeVisible();
    await expect(listed.getByText("Last run failed: E2E CRM did not respond")).toBeVisible();
    await expect(listed.getByText(/Invoice matching · At least once a day/)).toBeVisible();

    // ---- tidy ----
    await listed.getByRole("link", { name: code }).click();
    await expect(page).toHaveURL(/\/diagnostics\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await row.getByRole("button", { name: botName }).click();
    const again = page.getByTestId("drawer-panel");
    await again.getByRole("button", { name: "Remove", exact: true }).click();
    await again.getByRole("button", { name: "Remove the bot and its runs" }).click();
    await expect(task.getByText("No bot yet")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByRole("button", { name: "Restore" })).toBeVisible({ timeout: 15_000 });
  });
});
