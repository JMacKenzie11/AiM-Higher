import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildReminder, effectiveDueDate, previousWorkingDay, shorten, REMINDER_TITLE, type ReminderCommitment } from "./reminder-message";
import { commitmentsPageWindow, isOpenOnCommitmentsPage } from "@/lib/commitments/page-window";

// 2026-12-07 is a Monday.
const MON = "2026-12-07", TUE = "2026-12-08", WED = "2026-12-09", FRI = "2026-12-04", SAT = "2026-12-12", SUN = "2026-12-13";
let n = 0;
const CO = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const c = (description: string, due_date: string, company_id = CO): ReminderCommitment => ({ id: `c${++n}`, company_id, description, due_date });
const later = (k: number) => Array.from({ length: k }, (_, i) => c(`Later thing ${i}`, "2026-12-30"));

describe("the daily reminder's words", () => {
  it("due today only", () => {
    const r = buildReminder([c("Send Q1 forecast to Dana", WED), c("Update hiring plan", WED), ...later(2)], WED);
    expect(r).toMatchObject({ title: REMINDER_TITLE, body: "Due today: Send Q1 forecast to Dana, Update hiring plan. 2 other open commitments." });
  });

  it("still open from yesterday only", () => {
    const r = buildReminder([c("Book supplier call", TUE), ...later(5)], WED);
    expect(r?.body).toBe("Still open from yesterday: Book supplier call. 5 other open commitments.");
  });

  it("both on the same day make one message, due today first", () => {
    const r = buildReminder([c("Book supplier call", TUE), c("Send Q1 forecast to Dana", WED), ...later(4)], WED);
    expect(r?.body).toBe("Due today: Send Q1 forecast to Dana. Still open from yesterday: Book supplier call. 4 other open commitments.");
  });

  it("names at most three; the rest become the count", () => {
    const r = buildReminder([c("A one", WED), c("B two", WED), c("C three", TUE), c("D four", TUE), c("E five", WED)], WED);
    expect(r?.body).toBe("Due today: A one, B two, E five. 2 other open commitments.");
  });

  it("sends nothing when nothing is due today and nothing is left from yesterday", () => {
    expect(buildReminder([...later(3)], WED)).toBeNull();
    expect(buildReminder([], WED)).toBeNull();
  });

  it("a commitment two or more days overdue triggers nothing by itself, but is in the count", () => {
    expect(buildReminder([c("Old one", MON)], WED)).toBeNull();
    const r = buildReminder([c("Old one", MON), c("Today's", WED)], WED);
    expect(r?.body).toBe("Due today: Today's. 1 other open commitment.");
    expect(r?.badge).toBe(2);
  });

  it("opens the one commitment when it is the only one open, and the list otherwise, naming the company", () => {
    const one = c("Only one", WED);
    expect(buildReminder([one], WED)?.url).toBe(`/commitments?open=${one.id}&company=${CO}`);
    expect(buildReminder([c("x", WED), ...later(1)], WED)?.url).toBe(`/commitments?owner=me&company=${CO}`);
  });

  it("the company is the first named commitment's, due today first", () => {
    const r = buildReminder([c("Yesterday's", TUE, CO), c("Today's", WED, OTHER)], WED);
    expect(r?.url).toBe(`/commitments?owner=me&company=${OTHER}`);
  });

  it("cuts a long description to fit, at a word", () => {
    expect(shorten("Walk every active job site with the superintendent and send the punch list")).toBe("Walk every active job site with the…");
    expect(shorten("Short")).toBe("Short");
  });

  it("is plain: no exclamation marks, no emoji", () => {
    const r = buildReminder([c("Book supplier call", TUE), c("Send forecast", WED), ...later(3)], WED)!;
    expect(`${r.title} ${r.body}`).not.toMatch(/[!\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
});

describe("weekends", () => {
  it("due Friday and still open gets its nudge on Monday", () => {
    expect(previousWorkingDay(MON)).toBe(FRI);
    expect(buildReminder([c("Book supplier call", FRI)], MON)?.body).toBe("Still open from Friday: Book supplier call.");
  });

  it("due on a Saturday or Sunday counts as due Monday", () => {
    expect(effectiveDueDate(SAT)).toBe("2026-12-14");
    expect(effectiveDueDate(SUN)).toBe("2026-12-14");
    expect(buildReminder([c("Weekend one", SAT)], "2026-12-14")?.body).toBe("Due today: Weekend one.");
    expect(buildReminder([c("Weekend one", SAT)], "2026-12-15")?.body).toBe("Still open from yesterday: Weekend one.");
  });

  it("nothing is sent on a weekend", () => {
    expect(buildReminder([c("Due Saturday", SAT)], SAT)).toBeNull();
    expect(buildReminder([c("Due Friday", FRI)], "2026-12-05")).toBeNull();
    expect(buildReminder([c("Due Friday", FRI)], "2026-12-06")).toBeNull();
  });
});

describe("the reminder counts what the Commitments page shows", () => {
  it("open on the page is open to the reminder: deleted, parked, resolved and out-of-window rows are left out of both", () => {
    const thisFri = "2026-12-11";
    const w = commitmentsPageWindow("2026-10-01", thisFri);
    const rows = [
      { id: "a", company_id: CO, status: "open", week_ending: thisFri, due_date: WED, description: "Due today" },
      { id: "b", company_id: CO, status: "open", week_ending: "2026-12-04", due_date: TUE, description: "From yesterday" },
      { id: "c", company_id: CO, status: "open", week_ending: "2026-11-27", due_date: "2026-11-25", description: "Older, Needs attention" },
      { id: "d", company_id: CO, status: "open", week_ending: "2025-11-28", due_date: "2025-11-26", description: "Stranded in the year before the quarter" },
      { id: "e", company_id: CO, status: "open", week_ending: "2024-06-28", due_date: "2024-06-26", description: "Older than the page reaches" },
      { id: "f", company_id: CO, status: "kept_on_time", week_ending: thisFri, due_date: WED, description: "Done" },
      { id: "g", company_id: CO, status: "open", week_ending: thisFri, due_date: WED, description: "Deleted", deleted_at: "2026-12-01" },
      { id: "h", company_id: CO, status: "open", week_ending: thisFri, due_date: WED, description: "Parked", parked_at: "2026-12-01" },
      { id: "i", company_id: CO, status: "open", week_ending: "2026-12-18", due_date: "2026-12-16", description: "Next week" },
    ];
    const onPage = rows.filter((r) => isOpenOnCommitmentsPage(r, w));
    expect(onPage.map((r) => r.id)).toEqual(["a", "b", "c", "d", "i"]);
    const r = buildReminder(onPage, WED)!;
    // Named two, counted three: the five the page lists as open.
    expect(r.body).toBe("Due today: Due today. Still open from yesterday: From yesterday. 3 other open commitments.");
  });

  it("the page's loader uses that same window", () => {
    const src = readFileSync("src/lib/commitments/service.ts", "utf8");
    expect(src).toMatch(/commitmentsPageWindow\(/);
    expect(src).not.toMatch(/addDays\(thisFri, -84\)|addDays\(windowStart, -365\)/);
  });
});

describe("what the reminder may read", () => {
  it("never reads a coaching conversation, message or call", () => {
    for (const f of ["src/lib/push/reminder-message.ts", "src/lib/push/daily-reminder.ts", "src/lib/push/send.ts"]) {
      const src = readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/coaching_conversations|coaching_messages|coaching_calls|coaching_call/);
    }
  });
});
