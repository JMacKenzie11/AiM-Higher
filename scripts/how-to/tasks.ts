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
//   * A thing without a label is named for what it is: "click its
//     description", never "click its words" (Jason, 2026-12-07).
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
    // Recorded on next dev (npm run how-to:dev): on a local production
    // build the page does not refresh after this save (docs/e2e.md,
    // "Against a production build"), so the row would sit on "Saving…".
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
  {
    key: "commitments.edit",
    title: "Change a commitment's wording, date or notes",
    route: "/commitments",
    roles: [],
    as: "team_member",
    match: [
      "change a commitment", "edit a commitment", "reword a commitment", "rename a commitment",
      "change the wording", "add notes to a commitment", "commitment notes", "change a commitment's date",
    ],
    help: "commitments",
    watch: COMMITMENT_CODE,
    setup: async (c) => ({ id: await openCommitment(c, "Order the rebar for the Kuna footings", c.friday) }),
    play: async ({ page, say, click, type }) => {
      const r = row(page, "Order the rebar for the Kuna footings");
      await say("To change a commitment, click its description. It opens on the right.", async () => {
        await r.scrollIntoViewIfNeeded();
        await click(r.getByRole("button", { name: "Order the rebar for the Kuna footings" }));
      });
      await say("Change the wording so anyone can tell when it's done.", async () => {
        const what = page.locator("#work-commitment-what");
        await click(what);
        await what.press("ControlOrMeta+a");
        await what.pressSequentially("Order the rebar and anchor bolts for the Kuna footings", { delay: 30 });
      });
      await say("Use Notes for anything that doesn't fit: background, links, what was agreed.", async () => {
        await type(page.getByLabel("Commitment notes"), "Supplier quote is in the shared drive.");
      });
      await say("Moving the date asks for a short reason, so the pattern is visible over time.", async () => {
        await click(page.locator("#work-commitment-due"));
        await page.locator("#work-commitment-due").fill(new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10));
        await type(page.locator("#work-commitment-reason"), "Waiting on the engineer's sign-off");
      });
      await say("Press Save, and everyone sees the change.", async () => {
        await click(page.getByRole("button", { name: "Save", exact: true }));
        // The panel's heading takes the new wording once the page has it.
        await page.getByRole("heading", { name: /anchor bolts/ }).first().waitFor();
      });
    },
    cleanup: async (c, made) => removeCommitments(c, [made.id]),
  },
  {
    key: "commitments.repeat",
    title: "Set up a repeating commitment",
    route: "/commitments",
    roles: [],
    as: "team_member",
    match: [
      "repeating commitment", "recurring commitment", "weekly commitment", "commitment every week",
      "commitment that repeats", "ongoing commitment", "stop a commitment repeating",
    ],
    help: "commitments",
    watch: COMMITMENT_CODE,
    play: async ({ page, say, click, type }) => {
      await say("Something you do every week? Make it one commitment that repeats. Press Add a commitment.", async () => {
        await click(page.getByRole("button", { name: "Add a commitment" }).first());
      });
      await say("Say what you'll do each week.", async () => {
        await type(page.getByRole("textbox", { name: "New commitment", exact: true }), "Walk every active job site with the superintendent");
      });
      await say("Tick Repeats every week, then press Add commitment.", async () => {
        await click(page.getByRole("checkbox", { name: "Repeats every week" }));
        await click(page.getByTestId("commitment-add-submit"));
        await page.getByText("Added. Add another, or close.").waitFor();
      });
      await say("Each week counts on its own toward your follow-through. When you close it out, it records that week and moves on seven days.", async () => {
        await page.keyboard.press("Escape");
        await row(page, "Walk every active job site").scrollIntoViewIfNeeded();
      });
      await say("To stop it repeating, click its Ongoing tag.", async () => {
        const tag = row(page, "Walk every active job site").getByText(/Ongoing/).first();
        const box = await tag.boundingBox();
        if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 24 });
      });
    },
    cleanup: async (c, _made, startedAt) => {
      await c.db
        .from("commitments")
        .delete()
        .eq("company_id", c.me.company_id)
        .eq("description", "Walk every active job site with the superintendent")
        .gte("created_at", startedAt);
    },
  },
  {
    key: "issues.add",
    title: "Add an issue",
    route: "/issues",
    roles: [],
    as: "team_member",
    match: ["add an issue", "new issue", "raise an issue", "create an issue", "log an issue", "add a problem"],
    help: "issues",
    watch: ["src/components/work-drawer", "src/lib/issues", "src/lib/ui/simplify.ts"],
    play: async ({ page, say, click, type }) => {
      await say("Something stuck that the team should solve together? Add it as an issue. Press Add an issue.", async () => {
        await click(page.getByRole("button", { name: "Add an issue" }).first());
      });
      await say("Describe the problem in a sentence.", async () => {
        await type(page.locator("#work-issue-title"), "Concrete deliveries keep arriving late on the Kuna job");
      });
      await say("Under What do we want, say the outcome you're after.", async () => {
        await type(page.locator("#work-issue-want"), "Every pour starts on time");
      });
      await say("Press Add issue. The panel stays open, so you can add the first commitment to fix it.", async () => {
        await click(page.getByRole("button", { name: "Add issue", exact: true }));
        await page.getByRole("heading", { name: /Commitments/ }).first().waitFor();
      });
      await say("It's on the team's list for the weekly meeting.", async () => {
        await page.keyboard.press("Escape");
      });
    },
    cleanup: async (c, _made, startedAt) => {
      await c.db
        .from("issues")
        .delete()
        .eq("company_id", c.me.company_id)
        .eq("title", "Concrete deliveries keep arriving late on the Kuna job")
        .gte("created_at", startedAt);
    },
  },
];

export function taskByKey(key: string): Task {
  const t = TASKS.find((x) => x.key === key);
  if (!t) throw new Error(`No how-to task "${key}". Known: ${TASKS.map((x) => x.key).join(", ")}`);
  return t;
}
