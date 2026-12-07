import { test, expect, signIn, users } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

// A how-to video above Aimee's answer (lib/how-to/videos.ts; Jason,
// 2026-12-07).
//
// A team member asks plain Aimee how to add a commitment. Her help
// search matches the catalog, so the card comes first in her reply,
// above her written steps, and her words say nothing about a video.
// The card opens the video in a modal that Escape closes, handing focus
// back. Asked something with no video, there is no card and still no
// word about video.
//
// Writes on the dev clone: one catalog row, its own task key, removed
// afterwards; and the conversation, on E2E Fixture Co. The video is the
// real "Add a commitment" on Vimeo.

const TASK = "e2e.commitments.add";
const VIMEO_ID = "1253420035";

function db() {
  const url = process.env.LOCAL_INSTANCE_SUPABASE_URL;
  const key = process.env.LOCAL_INSTANCE_SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("LOCAL_INSTANCE_SUPABASE_* needed; see docs/e2e.md.");
  return createClient(url, key, { auth: { persistSession: false } });
}

async function sendIn(page: Page, text: string): Promise<Locator> {
  const bubbles = page.getByTestId("coach-bubble");
  const before = await bubbles.count();
  const composer = page.getByPlaceholder("Ask Aimee…");
  await expect(async () => {
    if ((await bubbles.count()) === before) {
      await composer.fill(text);
      await composer.press("Enter");
    }
    expect(await bubbles.count()).toBeGreaterThan(before);
  }).toPass({ timeout: 60_000 });
  await expect(bubbles).toHaveCount(before + 2, { timeout: 180_000 });
  await expect(composer).toBeEnabled({ timeout: 180_000 });
  return bubbles.last();
}

// Her words, without the card's.
async function wordsOf(bubble: Locator): Promise<string> {
  return bubble.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[data-testid="how-to-video-card"]').forEach((c) => c.remove());
    return (copy.innerText ?? copy.textContent ?? "").trim();
  });
}

test.describe("Aimee shows a how-to video", () => {
  test.describe.configure({ timeout: 480_000 });

  test.beforeAll(async () => {
    const { error } = await db()
      .from("how_to_videos")
      .upsert(
        {
          task_key: TASK,
          title: "Add a commitment",
          route: "/commitments",
          roles: [],
          match_phrases: ["add a commitment", "new commitment", "create a commitment"],
          duration_seconds: 35.2,
          video_url: `https://vimeo.com/${VIMEO_ID}`,
          vimeo_id: VIMEO_ID,
          added_via: "e2e",
        },
        { onConflict: "task_key" }
      );
    if (error) throw new Error(`catalog row: ${error.message}`);
  });

  test.afterAll(async () => {
    await db().from("how_to_videos").delete().eq("task_key", TASK);
  });

  test("the card comes first when she's asked how, opens and closes, and is absent otherwise", async ({ page }) => {
    await signIn(page, users.member());
    await page.goto("/ask-aimee");
    await page.getByRole("button", { name: /new conversation/i }).first().click();
    await expect(page).toHaveURL(/\/ask-aimee\/[0-9a-f-]{36}/, { timeout: 30_000 });

    const reply = await sendIn(page, "How do I add a commitment?");
    const card = reply.getByTestId("how-to-video-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText("Add a commitment");
    // First: above her text.
    const cardBox = await card.boundingBox();
    const firstText = await reply.locator("p, li").first().boundingBox();
    expect(cardBox && firstText && cardBox.y < firstText.y, "the card is above her text").toBe(true);
    // Her words carry the steps and say nothing about the video.
    const words = await wordsOf(reply);
    expect(words.length).toBeGreaterThan(20);
    expect(words.toLowerCase()).not.toMatch(/\bvideo\b|vimeo|how_to_video/);

    // Opens the video, without Vimeo's title or byline.
    await card.click();
    const modal = page.getByTestId("how-to-video-modal");
    await expect(modal).toBeVisible();
    const src = await modal.locator("iframe").getAttribute("src");
    expect(src).toContain(`player.vimeo.com/video/${VIMEO_ID}`);
    expect(src).toContain("title=0");
    expect(src).toContain("byline=0");
    // A click on the video (to pause it, say), and Escape still closes
    // it: the player is Vimeo's page, so the card takes focus back.
    await expect(modal.getByRole("button", { name: "Close video" })).toBeFocused();
    await modal.locator("iframe").click();
    await expect(modal.locator("iframe")).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    // Focus goes back to the card.
    await expect(card).toBeFocused();

    // From the keyboard, Tab reaches the player's controls.
    await card.press("Enter");
    await expect(modal).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(modal.locator("iframe")).toBeFocused();
    await modal.getByRole("button", { name: "Close video" }).click();
    await expect(modal).toHaveCount(0);

    // Asked something with no video: no card, no word about one.
    const other = await sendIn(page, "What does follow-through rate mean?");
    await expect(other.getByTestId("how-to-video-card")).toHaveCount(0);
    expect((await wordsOf(other)).toLowerCase()).not.toMatch(/\bvideo\b/);
  });
});
