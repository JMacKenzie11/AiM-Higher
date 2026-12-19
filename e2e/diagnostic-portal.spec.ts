import { createClient } from "@supabase/supabase-js";
import { test, expect, signIn, users } from "./fixtures";

// A client's login (0307), end to end. The system
// admin adds a client, two tasks (one deployed), a bot, and a person
// who can sign in.
// The invite email is not followed here: the person's password is set
// on the dev clone with the service key, as the invite link would.
// Signed in, the person lands on /portal and sees the hours their
// deployed task has saved, and how its bot is running (Bot health,
// 0352); every other page sends them back there. Then the admin
// removes their access, which deletes the account, and archives the
// client. Nothing here runs against anything but the dev clone.

function devAdmin() {
  const url = process.env.LOCAL_INSTANCE_SUPABASE_URL;
  const key = process.env.LOCAL_INSTANCE_SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("LOCAL_INSTANCE_SUPABASE_* needed; see docs/e2e.md.");
  return createClient(url, key, { auth: { persistSession: false } });
}

test.describe("Diagnostic client portal", () => {
  test("a client's person signs in and sees only their dashboard", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    const clientName = `E2E Portal Client ${stamp}`;
    const personName = `E2E Portal Person ${stamp}`;
    const email = `e2e-portal-${stamp}@example.com`;
    const password = `Portal-${stamp}-pass!`;

    await signIn(page, users.admin());
    await page.goto("/diagnostics/clients");
    await page.getByRole("button", { name: "Add a client" }).click();
    const drawer = page.getByTestId("drawer-panel");
    await drawer.getByLabel("Business name").fill(clientName);
    await drawer.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/diagnostics\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    const clientId = page.url().split("/").pop()!;

    // ---- the tasks and the bot the person will see (0334) ----
    // Order entry, deployed two weeks ago at 7 hours a week; Invoice
    // matching still being built.
    const tasks = page.getByRole("region", { name: "What we’re automating" });
    await tasks.getByLabel("Task", { exact: true }).fill("Order entry");
    await tasks.getByLabel("Hours saved a week").fill("7");
    await tasks.getByLabel("Status").selectOption("deployed");
    await tasks.getByRole("button", { name: "Add", exact: true }).click();
    await tasks.getByRole("button", { name: /^Order entry/ }).click();
    const taskDrawer = page.getByTestId("drawer-panel");
    const twoWeeksAgo = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
    await taskDrawer.getByLabel("Saving time since").fill(twoWeeksAgo);
    await taskDrawer.getByRole("button", { name: "Save" }).click();
    await expect(taskDrawer).toHaveCount(0, { timeout: 15_000 });
    await tasks.getByLabel("Task", { exact: true }).fill("Invoice matching");
    await tasks.getByLabel("Hours saved a week").fill("10");
    await tasks.getByLabel("Status").selectOption("building");
    await tasks.getByRole("button", { name: "Add", exact: true }).click();
    await expect(tasks.getByRole("button", { name: /^Invoice matching/ })).toBeVisible({ timeout: 15_000 });

    const bots = page.getByRole("region", { name: "Bots" });
    await bots.getByRole("button", { name: "Add a bot" }).click();
    const botDrawer = page.getByTestId("drawer-panel");
    await botDrawer.getByLabel("Bot name").fill(`E2E portal bot ${stamp}`);
    await botDrawer.getByLabel("Bot code").fill(`e2e-portal-${stamp}`);
    await botDrawer.getByLabel("Dollars per hour saved").fill("45");
    await botDrawer.getByLabel("Currency").selectOption("CAD");
    await botDrawer.getByLabel("Order entry").check();
    await botDrawer.getByRole("button", { name: "Save" }).click();
    await expect(bots.getByRole("row").filter({ hasText: `e2e-portal-${stamp}` }).getByText("Order entry")).toBeVisible({ timeout: 15_000 });

    // ---- the person ----
    const people = page.getByRole("region", { name: "People who can sign in" });
    await people.getByLabel("Name of the person to invite").fill(personName);
    await people.getByLabel("Email of the person to invite").fill(email);
    await people.getByRole("button", { name: "Send invite" }).click();
    const row = people.getByRole("row").filter({ hasText: personName });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.getByText(email)).toBeVisible();
    // Where they stand, and an invite can go again.
    await expect(row.getByTestId("person-status")).toHaveText(/Invited|Not invited/);
    await expect(row.getByRole("button", { name: "Resend invite" })).toBeVisible();

    // As the invite link would: a password, and the profile active.
    const admin = devAdmin();
    const { data: profile } = await admin.from("profiles").select("id, role").eq("full_name", personName).single();
    expect(profile?.role).toBe("diagnostic_client");
    await admin.auth.admin.updateUserById(profile!.id, { password, email_confirm: true });
    await admin.from("profiles").update({ status: "active" }).eq("id", profile!.id);

    // ---- signed in as the person ----
    const context = await browser.newContext();
    const client = await context.newPage();
    await client.goto("/sign-in");
    await client.getByLabel(/^email$/i).fill(email);
    await client.getByLabel(/^password$/i).fill(password);
    await client.getByRole("button", { name: /sign in/i }).click();
    // Sign-in sends everyone to / and the middleware routes them on, so
    // wait for the dashboard rather than a URL (as signIn does).
    await expect(client.getByRole("heading", { level: 1, name: "Your automations" })).toBeVisible({ timeout: 30_000 });
    // The client's name beside the AiMS HQ logo in the top bar.
    await expect(client.getByRole("banner").getByText(clientName)).toBeVisible();
    // The runs, as record_bot_run would write them, with a failed one
    // whose reason the client must never see.
    const { data: bot } = await admin.from("diagnostic_bots").select("id").eq("code", `e2e-portal-${stamp}`).single();
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    await admin.from("diagnostic_bot_runs").insert([
      { bot_id: bot!.id, ran_at: minutesAgo(30), result: "worked", items: 24 },
      { bot_id: bot!.id, ran_at: minutesAgo(60), result: "failed", items: 0, note: "E2E secret reason" },
    ]);
    await client.reload();
    // The dashboard (0334): 7 hours a week for two weeks and part of
    // today, at $45 an hour; what is coming; never the failure's reason
    // or the bot's code.
    await expect(client.getByText("Hours saved so far").first()).toBeVisible();
    await expect(client.getByTestId("hours-saved")).toHaveText(/^1[45]$/, { timeout: 15_000 });
    await expect(client.getByText(/^\$6[3-7]\d/)).toBeVisible({ timeout: 15_000 });
    await expect(client.getByRole("region", { name: "Where the time comes from" }).getByText("Order entry")).toBeVisible();
    await expect(client.getByRole("region", { name: "Coming next" }).getByText("Invoice matching")).toBeVisible();
    await expect(client.getByText("7 hours a week saved right now")).toBeVisible({ timeout: 15_000 });
    // Bot health (0352): the bot by its name, how it is running (its
    // newest run worked), its task, and when it first and last ran.
    const health = client.getByRole("region", { name: "Bot health" });
    await expect(health.getByText("1 of 1 running well")).toBeVisible();
    await expect(health.getByText(`E2E portal bot ${stamp}`)).toBeVisible();
    await expect(health.getByText("Running well", { exact: true })).toBeVisible();
    await expect(health.getByText("Order entry")).toBeVisible();
    await expect(health.getByText("First ran")).toBeVisible();
    await expect(health.getByText(/less than an hour ago/)).toBeVisible();
    await expect(client.getByText("E2E secret reason")).toHaveCount(0);
    await expect(client.getByText(`e2e-portal-${stamp}`)).toHaveCount(0);
    await expect(client.getByRole("img", { name: "AiMS HQ" })).toBeVisible();
    // Every other page sends them back.
    for (const path of ["/dashboard", "/diagnostics", "/admin/companies", `/portal-preview/${clientId}`, "/"]) {
      await client.goto(path);
      await expect(client).toHaveURL(/\/portal$/, { timeout: 15_000 });
    }
    await context.close();

    // ---- the system admin previews it (0313) ----
    await page.getByRole("link", { name: "See their portal" }).click();
    await expect(page).toHaveURL(new RegExp(`/portal-preview/${clientId}$`), { timeout: 15_000 });
    await expect(page.getByRole("status").filter({ hasText: /previewing .+ dashboard as they see it/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Your automations" })).toBeVisible();
    await expect(page.getByRole("banner").getByText(clientName)).toBeVisible();
    await expect(page.getByTestId("hours-saved")).toHaveText(/^1[45]$/, { timeout: 15_000 });
    await expect(page.getByText("E2E secret reason")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    await page.getByRole("link", { name: "Back to the client" }).click();
    await expect(page).toHaveURL(new RegExp(`/diagnostics/clients/${clientId}$`), { timeout: 15_000 });

    // ---- remove access, then tidy ----
    await page.reload();
    await row.getByRole("button", { name: "Remove access" }).click();
    await row.getByRole("button", { name: `Remove ${personName}` }).click();
    await expect(people.getByText(personName)).toHaveCount(0, { timeout: 15_000 });
    const { data: gone } = await admin.from("profiles").select("id").eq("id", profile!.id);
    expect(gone).toEqual([]);
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByRole("button", { name: "Restore" })).toBeVisible({ timeout: 15_000 });
  });
});
