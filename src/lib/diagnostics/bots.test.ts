import { describe, expect, it } from "vitest";
import { botHealth, intervalMs, runsThisWeek, suggestBotCode, weekStartUtc, type BotRun } from "./bots";

const weekly = { run_every: "week" as const, created_at: "2026-10-01T00:00:00Z" };
const daily = { ...weekly, run_every: "day" as const };
const run = (ran_at: string, result: "worked" | "failed" = "worked", note: string | null = null): BotRun => ({ ran_at, result, note });
const now = new Date("2026-10-29T12:00:00Z");

describe("botHealth", () => {
  it("is not live until one of its tasks is deployed, whatever its runs", () => {
    expect(botHealth(daily, [], [], now).status).toBe("not_live");
    expect(botHealth(daily, [null], [run("2026-10-01T00:00:00Z", "failed")], now).status).toBe("not_live");
  });

  it("runs well inside an interval and a half, is late past it, and stopped past two and a half", () => {
    expect(botHealth(daily, ["2026-10-01"], [run("2026-10-28T08:00:00Z")], now).status).toBe("running_well"); // 28h
    expect(botHealth(daily, ["2026-10-01"], [run("2026-10-27T23:00:00Z")], now).status).toBe("late"); // 37h
    expect(botHealth(daily, ["2026-10-01"], [run("2026-10-26T23:00:00Z")], now)).toMatchObject({ status: "stopped", reason: "Missed two runs in a row" });
  });

  it("lets a weekly bot go days without running: plugged in at the office now and then", () => {
    expect(botHealth(weekly, ["2026-10-01"], [run("2026-10-20T08:00:00Z")], now).status).toBe("running_well"); // 9 days
    expect(botHealth(weekly, ["2026-10-01"], [run("2026-10-17T08:00:00Z")], now).status).toBe("late"); // 12 days
  });

  it("lets a quarterly bot run once a quarter", () => {
    const q = { ...weekly, run_every: "quarter" as const };
    expect(botHealth(q, ["2026-08-01"], [run("2026-08-03T00:00:00Z")], now).status).toBe("running_well");
    expect(intervalMs("quarter")).toBe(92 * 86_400_000);
  });

  it("needs attention when the last run failed, giving its reason and how many in a row", () => {
    const h = botHealth(daily, ["2026-10-01"], [run("2026-10-29T07:00:00Z", "failed", "CRM did not respond"), run("2026-10-28T07:00:00Z", "failed"), run("2026-10-27T07:00:00Z")], now);
    expect(h).toEqual({ status: "needs_attention", reason: "Failed 2 times in a row: CRM did not respond", failedInARow: 2 });
    expect(botHealth(daily, ["2026-10-01"], [run("2026-10-29T07:00:00Z", "failed")], now).reason).toBe("Last run failed");
  });

  it("calls a bot that failed and then went quiet stopped", () => {
    expect(botHealth(daily, ["2026-10-01"], [run("2026-10-26T00:00:00Z", "failed")], now).status).toBe("stopped");
  });

  it("starts the clock at the first deployed task, or when the bot was added if later", () => {
    expect(botHealth(daily, ["2026-10-29"], [], now).status).toBe("running_well");
    expect(botHealth(daily, ["2026-10-20", null], [], now)).toMatchObject({ status: "stopped", reason: "No run reported since its task was deployed" });
    expect(botHealth({ ...daily, created_at: "2026-10-29T06:00:00Z" }, ["2026-09-01"], [], now).status).toBe("running_well");
  });
});

describe("weeks", () => {
  it("starts a week on Monday UTC and counts this week's runs", () => {
    expect(new Date(weekStartUtc(now)).toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(runsThisWeek([run("2026-10-29T00:00:00Z"), run("2026-10-26T00:00:00Z"), run("2026-10-25T23:00:00Z")], now)).toBe(2);
  });
});

describe("suggestBotCode", () => {
  it("joins the client's first word and the task's name", () => {
    expect(suggestBotCode("Northline Fabrication", "Supplier invoice matching")).toBe("northline-supplier-invoice-matching");
    expect(suggestBotCode("Café Rouge", "Orders & quotes")).toBe("cafe-orders-quotes");
  });
});
