import { test, expect, signIn, users } from "./fixtures";
import { createClient } from "@supabase/supabase-js";

// "Ask Aimee about this meeting" on a team meeting's page (Jason,
// 2026-12-03). A question there opens her panel and asks it as the
// person, and she answers from the meeting beside her: the page context
// carries the meeting's id, which read_meeting takes.
//
// Writes on E2E Fixture Co only: one panel conversation. Panel
// conversations are never distilled into memory.

function db() {
  const url = process.env.LOCAL_INSTANCE_SUPABASE_URL;
  const key = process.env.LOCAL_INSTANCE_SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("LOCAL_INSTANCE_SUPABASE_* needed; see docs/e2e.md.");
  return createClient(url, key, { auth: { persistSession: false } });
}

test.describe("Ask Aimee about this meeting", () => {
  test.describe.configure({ timeout: 480_000 });
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a question on the card opens her panel, asks it there, and she answers about the meeting", async ({ page }) => {
    // meetings-kind: reads the fixture's team meeting.
    const { data: meeting } = await db()
      .from("meetings")
      .select("id")
      .eq("meeting_title", "E2E Leadership Meeting")
      .eq("kind", "team")
      .limit(1)
      .maybeSingle();
    expect(meeting, "no fixture meeting; reseed with npm run seed:e2e").toBeTruthy();

    await signIn(page, users.member());
    await page.goto(`/leadership/meetings/${(meeting as { id: string }).id}`);
    const card = page.getByRole("region", { name: "Ask Aimee about this meeting" });
    await expect(card).toBeVisible({ timeout: 30_000 });

    const question = "Who owns what from this meeting?";
    await card.getByRole("button", { name: question }).click();

    const panel = page.locator('[data-testid="aimee-panel"]');
    await expect(panel).toBeVisible();
    const bubbles = panel.getByTestId("coach-bubble");
    // The question went in as the person's message, once, and she answered.
    await expect(bubbles.filter({ hasText: question })).toHaveCount(1, { timeout: 60_000 });
    await expect(panel.getByPlaceholder("Ask Aimee…")).toBeEnabled({ timeout: 180_000 });
    await expect(bubbles.last()).not.toContainText(question, { timeout: 180_000 });
    const reply = (await bubbles.last().innerText()).trim().toLowerCase();
    expect(reply.length).toBeGreaterThan(20);
    // She knew which meeting: no asking which one, no "I can't see it".
    expect(reply).not.toMatch(/which meeting|(can't|cannot|don't have access to) (see|find|open|read)/);
  });
});
