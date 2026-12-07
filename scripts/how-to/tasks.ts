// THE HOW-TO VIDEOS, AS SCRIPTS (Jason, 2026-12-07).
//
// One entry per video. Each says what the video is for (title, page,
// who it's for, what a person might ask), what Aimee says, and what
// the screen does while she says it. record.mts plays it on the dev
// copy of Meridian and records it, silent; a Grok Bot voices the
// narration in Aimee's voice, timed to the cues the recording writes.
//
// RULES FOR A SCRIPT
//   * A minute at most, all in. record.mts refuses a longer one.
//   * The words on screen, exactly: a button is named as it reads.
//   * From the page's help (docs/help/<page>.md), which is where
//     Aimee's written steps come from, so the two never disagree.
//   * It undoes what it adds: setup() makes what the video needs and
//     returns the ids cleanup() removes.
//   * A change to the screen changes its script in the same PR
//     (npm run how-to:stale lists the ones behind).

import type { Page } from "playwright";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Role = "team_member" | "company_admin" | "aims_guide" | "system_admin" | "facilitator";

export type Ctx = {
  page: Page;
  db: SupabaseClient; // the dev clone, service role
  me: { id: string; full_name: string; company_id: string };
  today: string; // YYYY-MM-DD in the company's timezone
  friday: string; // this week's Friday
  // Aimee says `line` while `act` runs; the next line waits for both.
  say: (line: string, act?: () => Promise<void>) => Promise<void>;
  // Moves the visible cursor to an element and clicks it.
  click: (selector: Parameters<Page["locator"]>[0] | ReturnType<Page["locator"]>) => Promise<void>;
  // Types as a person would, a little at a time.
  type: (target: ReturnType<Page["locator"]>, text: string) => Promise<void>;
  pause: (ms: number) => Promise<void>;
};

export type Task = {
  key: string; // page.task, the catalog's id
  title: string; // what the card in Aimee's chat says
  route: string;
  roles: Role[]; // who it's for; empty is everyone
  as: "team_member" | "company_admin"; // whose screen it's recorded on
  match: string[]; // what a person might ask
  help: string; // the help page it follows
  // Code shared with other pages that the video shows (stale.mts): a
  // change there puts the video behind as surely as one in the page.
  watch: string[];
  setup?: (c: Omit<Ctx, "say" | "click" | "type" | "pause" | "page">) => Promise<Record<string, string>>;
  play: (c: Ctx, made: Record<string, string>) => Promise<void>;
  cleanup: (c: Omit<Ctx, "say" | "click" | "type" | "pause" | "page">, made: Record<string, string>, startedAt: string) => Promise<void>;
};

// The visible row: the page also holds hidden copies of a row.
const row = (page: Page, text: string) => page.getByTestId("commitment-row").filter({ hasText: text, visible: true }).first();

async function openCommitment(c: Omit<Ctx, "say" | "click" | "type" | "pause" | "page">, description: string, due: string) {
  const { data, error } = await c.db
    .from("commitments")
    .insert({
      company_id: c.me.company_id,
      owner_id: c.me.id,
      created_by: c.me.id,
      description,
      due_date: due,
      week_ending: due,
      status: "open",
    })
    .select("id")
    .single<{ id: string }>();
  if (error) throw new Error(`setup: ${error.message}`);
  return data.id;
}

async function removeCommitments(c: Omit<Ctx, "say" | "click" | "type" | "pause" | "page">, ids: string[]) {
  const live = ids.filter(Boolean);
  if (live.length) await c.db.from("commitments").delete().in("id", live);
}

// What every Commitments video shows besides its page: the work drawer
// that adds one, and the actions that save the changes.
const COMMITMENT_CODE = ["src/components/work-drawer", "src/lib/commitments", "src/lib/ui/simplify.ts"];

export const TASKS: Task[] = [
  {
    key: "commitments.add",
    title: "Add a commitment",
    route: "/commitments",
    roles: [],
    as: "team_member",
    match: ["add a commitment", "new commitment", "create a commitment", "make a commitment", "log a commitment"],
    help: "commitments",
    watch: COMMITMENT_CODE,
    play: async ({ page, say, click, type, friday }) => {
      await say("Here's how to add a commitment. On the Commitments page, press Add a commitment, at the top right.", async () => {
        await click(page.getByRole("button", { name: "Add a commitment" }).first());
      });
      const field = page.getByRole("textbox", { name: "New commitment", exact: true });
      await say("Say what you'll do, in a few words, so anyone can tell when it's done.", async () => {
        await type(field, "Send the West Ada safety packet to the district");
      });
      await say("Pick what it's linked to: one of this quarter's priorities, or leave it operational.", async () => {
        const link = page.locator("#work-new-commitment-link");
        await click(link);
        const value = await link.locator("option").nth(1).getAttribute("value");
        if (value) await link.selectOption(value);
      });
      await say("The owner starts as you. Set the due date, then press Add commitment.", async () => {
        await page.locator("#work-new-commitment-due").fill(friday);
        await click(page.getByTestId("commitment-add-submit"));
      });
      await say("That's it. It's on your list, and the team sees it in the weekly meeting.", async () => {
        await page.keyboard.press("Escape");
        await row(page, "West Ada safety packet").scrollIntoViewIfNeeded();
      });
    },
    cleanup: async (c, _made, startedAt) => {
      await c.db
        .from("commitments")
        .delete()
        .eq("company_id", c.me.company_id)
        .eq("description", "Send the West Ada safety packet to the district")
        .gte("created_at", startedAt);
    },
  },
  {
    key: "commitments.close-out",
    title: "Close out a commitment",
    route: "/commitments",
    roles: [],
    as: "team_member",
    match: ["close out a commitment", "mark a commitment kept", "mark kept", "complete a commitment", "mark a commitment done", "finish a commitment"],
    help: "commitments",
    watch: COMMITMENT_CODE,
    setup: async (c) => ({ id: await openCommitment(c, "Confirm the crane booking for the Kuna pour", c.friday) }),
    play: async ({ page, say, click }) => {
      const r = row(page, "Confirm the crane booking");
      await say("When you've done what you said you would, close it out.", async () => {
        await r.scrollIntoViewIfNeeded();
      });
      await say("Click the circle to the left of your commitment.", async () => {
        await click(r.getByRole("button", { name: "Open actions" }));
      });
      await say("Choose Mark kept. If it's past its due date, it says Mark kept, late.", async () => {
        await click(page.getByRole("menuitem", { name: /Mark kept/ }).first());
      });
      await say("It's marked kept, and it counts toward your follow-through. Changed your mind? Press Undo, right beside it.");
    },
    cleanup: async (c, made) => removeCommitments(c, [made.id]),
  },
  {
    key: "commitments.move-or-hand-off",
    title: "Move or hand off a commitment you can't keep",
    route: "/commitments",
    roles: [],
    as: "team_member",
    match: ["reschedule a commitment", "move a commitment", "change the due date", "hand off a commitment", "reassign a commitment", "give a commitment to someone else", "park a commitment"],
    help: "commitments",
    watch: COMMITMENT_CODE,
    // NOT RECORDED YET (2026-12-07): on the dev clone the Reschedule
    // save's response is aborted and the row stays on "Saving…" until a
    // reload. Recorded once that is understood, not around it.
    // Due Wednesday and moved to Friday, so it stays in this week's list
    // on camera (the page shows this week and prior weeks only).
    setup: async (c) => ({
      id: await openCommitment(c, "Walk the Caldwell site with the new foreman", new Date(Date.parse(c.friday) - 2 * 864e5).toISOString().slice(0, 10)),
    }),
    play: async ({ page, say, click, type, friday }) => {
      const r = row(page, "Walk the Caldwell site");
      await say("Can't keep a commitment on time? Move it before it's late.", async () => {
        await r.scrollIntoViewIfNeeded();
      });
      await say("Click the circle and choose Reschedule.", async () => {
        await click(r.getByRole("button", { name: "Open actions" }));
        await click(page.getByRole("menuitem", { name: /Reschedule/ }).first());
      });
      await say("Pick the new date, add a short reason, and press Reschedule.", async () => {
        const date = r.locator('input[type="date"]').first();
        await date.fill(friday);
        await type(r.getByPlaceholder("Enter a reason for moving the due date"), "Foreman starts next week");
        await click(r.locator("button:visible").filter({ hasText: /^Reschedule$/ }));
        // The row is busy until the page has refreshed with the new date.
        await r.getByText("Reason: Foreman starts next week").waitFor();
      });
      await say("If it's really someone else's, click your name on it and pick the new owner.", async () => {
        await click(r.getByRole("button", { name: /^Reassign owner from/ }));
      });
      await say("Either way, the team can see where it stands, and nothing slips quietly.", async () => {
        await page.keyboard.press("Escape");
      });
    },
    cleanup: async (c, made) => removeCommitments(c, [made.id]),
  },
];

export function taskByKey(key: string): Task {
  const t = TASKS.find((x) => x.key === key);
  if (!t) throw new Error(`No how-to task "${key}". Known: ${TASKS.map((x) => x.key).join(", ")}`);
  return t;
}
