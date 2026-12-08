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
//   * Every commitment on screen is a good one: it passes the clarity
//     check green (a due date, and a finish line you can see), so the
//     video never shows a red dot (Jason, 2026-12-07). Test new wording
//     against src/lib/commitments/clarity.ts's prompt before recording.
//     One the app adds is scored by the app; one setup() inserts carries
//     the green score itself (CLEAR), since setup skips the scorer.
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
  // Who, by name, when the first of that role won't do: a video about
  // a function's numbers needs someone who leads one.
  person?: string;
  match: string[]; // what a person might ask
  help: string; // the help page it follows
  // Code shared with other pages that the video shows (stale.mts): a
  // change there puts the video behind as surely as one in the page.
  watch: string[];
  setup?: (c: Omit<Ctx, "say" | "click" | "type" | "pause" | "page">) => Promise<Record<string, string>>;
  play: (c: Ctx, made: Record<string, string>) => Promise<void>;
  cleanup: (c: Omit<Ctx, "say" | "click" | "type" | "pause" | "page">, made: Record<string, string>, startedAt: string) => Promise<void>;
};

// The score the app's clarity check gives every commitment a script
// inserts: each was run three times against its prompt and passed all
// three. Wording that hasn't been checked that way doesn't go in.
const CLEAR = { clarity_timeline: true, clarity_success: true, clarity_note: null };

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
      ...CLEAR,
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


type Base = Omit<Ctx, "say" | "click" | "type" | "pause" | "page">;

// An issue of mine at the foot of the open list, as Add an issue makes one.
async function openIssue(c: Base, title: string, desired: string) {
  const { data: top } = await c.db
    .from("issues")
    .select("rank")
    .eq("company_id", c.me.company_id)
    .order("rank", { ascending: false })
    .limit(1)
    .maybeSingle<{ rank: number }>();
  const { data, error } = await c.db
    .from("issues")
    .insert({ company_id: c.me.company_id, title, desired_outcome: desired, rank: (top?.rank ?? -1) + 1, created_by: c.me.id })
    .select("id")
    .single<{ id: string }>();
  if (error) throw new Error(`setup: ${error.message}`);
  return data.id;
}

async function removeIssue(c: Base, id: string) {
  if (!id) return;
  await c.db.from("commitments").delete().eq("issue_id", id);
  await c.db.from("issues").delete().eq("id", id);
}

const ISSUE_CODE = ["src/components/work-drawer", "src/lib/issues", "src/app/(app)/issues", "src/lib/ui/simplify.ts"];
const DASHBOARD_CODE = ["src/lib/welcome", "src/lib/measures", "src/app/(app)/measures/board", "src/lib/ui/simplify.ts"];

// The measure the numbers video logs, and the one who leads its function.
const LOGGED = { person: "Hank Ostergaard", measure: "Toolbox talks delivered this week" };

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
        await type(page.getByRole("textbox", { name: "New commitment", exact: true }), "Walk every active job site with the superintendent and send the team the punch list");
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
        .eq("description", "Walk every active job site with the superintendent and send the team the punch list")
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
  {
    key: "issues.add-commitment",
    title: "Add a commitment to an issue",
    route: "/issues",
    roles: [],
    as: "team_member",
    match: [
      "add a commitment to an issue", "commitment on an issue", "next step on an issue",
      "commit to an issue", "work on an issue", "issue commitment",
    ],
    help: "issues",
    watch: ISSUE_CODE,
    setup: async (c) => ({ id: await openIssue(c, "Submittals for the Kuna job keep coming back late", "Every submittal is back within a week") }),
    play: async ({ page, say, click, type, friday }, made) => {
      const line = page.locator(`#issue-${made.id}`);
      await say("To take the next step on an issue, open it: click its description.", async () => {
        await line.scrollIntoViewIfNeeded();
        await click(line.getByRole("button", { name: "Submittals for the Kuna job keep coming back late" }));
      });
      await say("Under Commitments, type the next step in New commitment.", async () => {
        await type(page.locator(`#work-add-${made.id}`), "Get the architect's sign-off on the two oldest submittals");
      });
      await say("The owner starts as you. Set the due date, then press Add.", async () => {
        // The issue's own Commitments section: the page has other date fields.
        const section = page.locator(`#work-add-${made.id}`).locator("xpath=ancestor::section[1]");
        await section.getByLabel("Due date").fill(friday);
        await click(section.getByRole("button", { name: "Add", exact: true }));
        const added = section.getByText("Get the architect's sign-off on the two oldest submittals").first();
        await added.waitFor();
        // Centred: the panel's sticky header covers a row merely "in view".
        await added.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "smooth" }));
      });
      await say("It's on the issue, and it shows on Commitments too, tagged From issue. It counts like any other.");
      await say("On someone else's issue, ask them or your company admin to add it.", async () => {
        await page.keyboard.press("Escape");
      });
    },
    cleanup: async (c, made) => removeIssue(c, made.id),
  },
  {
    key: "issues.resolve",
    title: "Resolve an issue",
    route: "/issues",
    roles: [],
    as: "team_member",
    match: ["resolve an issue", "close an issue", "issue is solved", "issue is fixed", "mark an issue resolved", "finish an issue"],
    help: "issues",
    watch: ISSUE_CODE,
    setup: async (c) => {
      const id = await openIssue(c, "Punch lists on Caldwell keep growing after walkthroughs", "Punch lists close within two weeks");
      const { error } = await c.db.from("commitments").insert({
        company_id: c.me.company_id,
        owner_id: c.me.id,
        created_by: c.me.id,
        description: "Book a second walkthrough with the owner's rep",
        due_date: c.friday,
        week_ending: c.friday,
        status: "open",
        issue_id: id,
        ...CLEAR,
      });
      if (error) throw new Error(`setup: ${error.message}`);
      return { id };
    },
    play: async ({ page, say, click }, made) => {
      const line = page.locator(`#issue-${made.id}`);
      await say("When an issue is solved, resolve it. Only do it once the work has actually landed.", async () => {
        await line.scrollIntoViewIfNeeded();
      });
      await say("Tick the round check at the left of its line.", async () => {
        await click(line.getByRole("button", { name: "Resolve this issue" }));
      });
      await say("It tells you how many open commitments close with it. Those don't count as kept or missed, so to count one as kept, mark it kept first.", async () => {
        await page.getByRole("dialog").getByText(/close with it/).waitFor();
      });
      await say("Press Resolve. It moves to Resolved issues, at the bottom, with every commitment it took to get there.", async () => {
        await click(page.getByRole("dialog").getByRole("button", { name: "Resolve", exact: true }));
        await line.waitFor({ state: "detached" });
        const resolved = page.getByText("Punch lists on Caldwell keep growing after walkthroughs").last();
        await resolved.waitFor();
        await resolved.scrollIntoViewIfNeeded();
      });
    },
    cleanup: async (c, made) => removeIssue(c, made.id),
  },
  {
    key: "measures.log",
    title: "Log your function's numbers",
    route: "/measures",
    roles: [],
    as: "team_member",
    person: LOGGED.person,
    match: [
      "log my numbers", "log our numbers", "enter my numbers", "log a number", "enter a number",
      "log this week's numbers", "update my numbers", "log a measure", "critical success factor numbers", "weekly numbers",
    ],
    help: "measures",
    watch: ["src/app/(app)/measures/MeasuresGrid.tsx", "src/lib/measures", "src/lib/ui/simplify.ts"],
    // This week's value as it was, so cleanup puts it back exactly.
    setup: async (c) => {
      const { data: m, error } = await c.db
        .from("success_measures")
        .select("id")
        .eq("company_id", c.me.company_id)
        .eq("description", LOGGED.measure)
        .eq("archived", false)
        .single<{ id: string }>();
      if (error || !m) throw new Error(`setup: ${LOGGED.measure}: ${error?.message}`);
      const { data: e, error: readError } = await c.db
        .from("success_measure_entries")
        .select("id, value_number, value_text, entered_by")
        .eq("measure_id", m.id)
        .eq("week_ending", c.friday)
        .maybeSingle<{ id: string; value_number: number | null; value_text: string | null; entered_by: string | null }>();
      // Unread is not empty: cleanup would delete a number it never saw.
      if (readError) throw new Error(`setup: reading this week's ${LOGGED.measure}: ${readError.message}`);
      return { measure: m.id, before: JSON.stringify(e ?? null) };
    },
    play: async ({ page, say, type, click }) => {
      const box = page.getByRole("textbox", { name: new RegExp(`^${LOGGED.measure}, Week`) }).last();
      await say("If you lead a function, you log its numbers here, on Critical Success Factors. Your rows have a box for each week that's due.", async () => {
        await box.scrollIntoViewIfNeeded();
      });
      await say("Type this week's number in its box.", async () => {
        await click(box);
        await box.fill("");
        await type(box, "6"); // over its target of 5, so the edge shows green
      });
      await say("It saves as you go. A green edge means on target, red means off.", async () => {
        await page.keyboard.press("Tab");
        await page.getByText("Changes save as you go").waitFor();
      });
      await say("If a measure is connected to an external system, its number comes in on its own.");
      await say("Show only what needs a number lists just the rows you still owe.", async () => {
        await click(page.getByRole("button", { name: /Show only what needs a number/ }));
      });
    },
    cleanup: async (c, made, startedAt) => {
      if (!made.measure) return;
      const before = JSON.parse(made.before ?? "null") as { id: string; value_number: number | null; value_text: string | null; entered_by: string | null } | null;
      if (before) {
        await c.db
          .from("success_measure_entries")
          .update({ value_number: before.value_number, value_text: before.value_text, entered_by: before.entered_by })
          .eq("id", before.id);
      } else {
        await c.db.from("success_measure_entries").delete().eq("measure_id", made.measure).eq("week_ending", c.friday);
      }
      await c.db.from("success_measure_entry_changes").delete().eq("measure_id", made.measure).gte("changed_at", startedAt);
    },
  },
  {
    key: "dashboard.this-week",
    title: "Your week at a glance",
    route: "/dashboard",
    roles: [],
    as: "team_member",
    match: ["this week tab", "week at a glance", "home page", "honor roll", "week in review", "done this week", "follow-through last week"],
    help: "dashboard",
    watch: DASHBOARD_CODE,
    play: async ({ page, say, click, pause }) => {
      const hover = async (target: ReturnType<Page["locator"]>) => {
        await target.scrollIntoViewIfNeeded();
        const b = await target.boundingBox();
        if (b) await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 40), { steps: 24 });
      };
      await say("Home opens on This week: how the week is going, at a glance.", async () => {
        await pause(800);
      });
      await say("The recap video of your last weekly meeting is at the top, when there is one.", async () => {
        await hover(page.getByRole("region", { name: "Weekly recap video" }));
      });
      await say("Follow-through last week is the share of commitments kept on time. Done this week counts what's already finished.", async () => {
        await hover(page.getByText("Follow-through last week").first());
        await pause(1200);
        await hover(page.getByText("Done this week").first());
      });
      await say("Week in review sums up what's worth knowing. The honor roll is everyone who kept every commitment due last week.", async () => {
        await hover(page.getByText("Week in review").first());
        await pause(1500);
        await hover(page.getByText("Honor roll").first());
      });
      await say("Open commitments shows what's due by the end of next week. Switch to By person, and click any one to open it.", async () => {
        await hover(page.getByText("Open commitments").first());
        await click(page.getByRole("button", { name: "By person" }));
      });
    },
    cleanup: async () => {},
  },
  {
    key: "dashboard.company",
    title: "How the company is doing",
    route: "/dashboard",
    roles: [],
    as: "team_member",
    match: [
      "dashboard tab", "company dashboard", "how the company is doing", "how is the company doing",
      "read the dashboard", "where to lend support", "strategic progress",
    ],
    help: "dashboard",
    watch: DASHBOARD_CODE,
    play: async ({ page, say, click, pause }) => {
      const hover = async (target: ReturnType<Page["locator"]>) => {
        await target.scrollIntoViewIfNeeded();
        const b = await target.boundingBox();
        if (b) await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 40), { steps: 24 });
      };
      await say("For how the quarter is going, open the Dashboard tab.", async () => {
        await click(page.getByRole("navigation", { name: "Dashboard views" }).getByRole("link", { name: "Dashboard" }));
        await page.getByRole("region", { name: "Company summary" }).waitFor();
      });
      await say("Follow-Through Rate is at the top: the share of this quarter's commitments kept on time. Point at any number to see what it means.", async () => {
        await hover(page.getByRole("region", { name: "Company summary" }).getByText("Follow-Through Rate").first());
        await pause(1500);
      });
      await say("Strategic Progress, On Track and Open This Week sit under it.", async () => {
        await hover(page.getByText("On Track").first());
      });
      await say("Further down, every function's numbers for the last thirteen weeks, against target.", async () => {
        await hover(page.getByRole("tablist", { name: "Board view" }));
      });
      await say("Where to lend support lists everyone, lowest follow-through first. Click a name to open their scorecard.", async () => {
        await hover(page.getByRole("heading", { name: "Where to lend support" }));
      });
    },
    cleanup: async () => {},
  },
  {
    key: "meeting.run",
    title: "Run your weekly meeting",
    route: "/meeting",
    roles: [],
    as: "team_member",
    match: [
      "run the meeting", "run our meeting", "run a meeting", "run the weekly meeting", "run our weekly meeting",
      "facilitate the meeting", "lead the weekly meeting", "start the meeting", "meeting agenda",
    ],
    help: "meeting",
    watch: ["src/app/(app)/meeting", "src/lib/meeting", "src/lib/ui/simplify.ts"],
    // Ticking someone as here writes this week's attendance. The video
    // ticks a person nobody has marked yet and cleanup takes off only
    // that mark: an existing one is never touched, since its insert
    // trigger would restamp who marked it and when.
    setup: async (c) => {
      const { data: marked, error } = await c.db
        .from("meeting_attendance")
        .select("profile_id")
        .eq("company_id", c.me.company_id)
        .eq("week_ending", c.friday);
      if (error) throw new Error(`setup: reading this week's attendance: ${error.message}`);
      const here = new Set((marked ?? []).map((r) => r.profile_id as string));
      if (here.has(c.me.id)) throw new Error(`setup: ${c.me.full_name} is already marked here this week; take the mark off on dev, or record another week.`);
      return { tick: c.me.id };
    },
    play: async ({ page, say, click, pause, me }) => {
      const agenda = page.getByRole("navigation", { name: "Meeting agenda" });
      const step = async (label: string) => {
        await click(agenda.getByRole("link", { name: label }));
        await agenda.getByRole("link", { name: label }).and(page.locator('[aria-current="step"]')).waitFor();
        await page.mouse.wheel(0, 0);
      };
      await say("Run your weekly meeting from Run the meeting, on the screen everyone's looking at. The agenda runs across the top, with a timer beside it.", async () => {
        await pause(1500);
      });
      await say("Start with Check-in. Tick who's here, then go round the room on what went well.", async () => {
        await click(page.getByRole("list", { name: "Who's here" }).getByRole("button", { name: new RegExp(me.full_name) }));
      });
      await say("Headlines: each functional area's update on the week.", async () => {
        await step("Headlines");
      });
      await say("Then the numbers, and the quarter's priorities.", async () => {
        await step("Numbers");
        await pause(1800);
        await step("Strategy");
      });
      await say("Commitments: each person's week. Close them out, or add new ones, right here.", async () => {
        await step("Commitments");
      });
      await say("Solve: talk the issues through, in order, and add the next commitment to each.", async () => {
        await step("Solve");
      });
      await say("Close shows what changed while you met. Press Next to move on, or click any step. Everything here is the same as on its own page.", async () => {
        await step("Close");
      });
    },
    // Only the mark this take made: none if setup never returned.
    cleanup: async (c, made, startedAt) => {
      if (!made.tick) return;
      await c.db
        .from("meeting_attendance")
        .delete()
        .eq("company_id", c.me.company_id)
        .eq("week_ending", c.friday)
        .eq("profile_id", made.tick)
        .gte("marked_at", startedAt);
    },
  },
];

export function taskByKey(key: string): Task {
  const t = TASKS.find((x) => x.key === key);
  if (!t) throw new Error(`No how-to task "${key}". Known: ${TASKS.map((x) => x.key).join(", ")}`);
  return t;
}
