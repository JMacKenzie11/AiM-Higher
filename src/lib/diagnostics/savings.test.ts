import { describe, expect, it } from "vitest";
import { computeSavings, type SavingsBot, type SavingsTask } from "./savings";

const task = (over: Partial<SavingsTask>): SavingsTask => ({ id: "t1", name: "Expired property lookup", hours_saved: 7, status: "deployed", deployed_on: "2026-11-01", bot_ids: [], ...over });
const bot = (over: Partial<SavingsBot>): SavingsBot => ({ id: "b1", run_every: "week", hourly_rate: 50, currency: "USD", created_at: "2026-11-01T00:00:00Z", runs: [], ...over });
const now = new Date("2026-11-15T00:00:00Z"); // 14 days after Nov 1

describe("computeSavings", () => {
  it("counts a deployed task's hours a week from the day it was deployed", () => {
    const s = computeSavings([task({})], [], now);
    expect(s.hours).toBeCloseTo(14);
    expect(s.money).toBe(0); // no bot, no rate
    expect(s.hoursPerWeekNow).toBe(7);
  });

  it("does not count tasks that are not deployed, and sums them as coming", () => {
    const s = computeSavings([task({ status: "building", deployed_on: null, hours_saved: 3 }), task({ id: "t2", status: "requirements", deployed_on: null, hours_saved: 6 })], [], now);
    expect(s.hours).toBe(0);
    expect(s.hoursPerWeekComing).toBe(9);
    expect(s.deployed).toBe(0);
  });

  it("prices hours at the bot's rate, shared equally between several bots", () => {
    const runs = [{ ran_at: "2026-11-14T08:00:00Z", result: "worked" as const }];
    const s = computeSavings([task({ bot_ids: ["b1", "b2"] })], [bot({ runs }), bot({ id: "b2", hourly_rate: 70, runs })], now);
    expect(s.hours).toBeCloseTo(14);
    expect(s.money).toBeCloseTo(14 * 60);
    expect(s.currency).toBe("USD");
  });

  it("stops counting the days after a bot has gone quiet for two and a half intervals", () => {
    // Daily bot, last ran Nov 3 00:00. The days ending Nov 2 and Nov 3
    // are in its grace; those ending Nov 4 and Nov 5 are within two and
    // a half days of the run; from the day ending Nov 6 it is quiet.
    const b = bot({ run_every: "day", runs: [{ ran_at: "2026-11-03T00:00:00Z", result: "worked" }] });
    const s = computeSavings([task({ bot_ids: ["b1"] })], [b], now);
    expect(s.hours).toBeCloseTo(4);
    expect(s.hoursPerWeekNow).toBe(0);
    expect(s.tasks[0].countingNow).toBe(false);
  });

  it("counts every day for a quarterly bot that ran once", () => {
    const b = bot({ run_every: "quarter", runs: [{ ran_at: "2026-11-02T00:00:00Z", result: "worked" }] });
    expect(computeSavings([task({ bot_ids: ["b1"] })], [b], now).hours).toBeCloseTo(14);
  });

  it("gives the days before the bot was added the benefit of the doubt", () => {
    const b = bot({ run_every: "week", created_at: "2026-11-14T00:00:00Z" });
    expect(computeSavings([task({ bot_ids: ["b1"] })], [b], now).hours).toBeCloseTo(14);
  });

  it("builds cumulative weeks from the first deployed week, and this month's hours", () => {
    const s = computeSavings([task({})], [], now);
    expect(s.weeks.map((w) => new Date(w.start).toISOString().slice(0, 10))).toEqual(["2026-10-26", "2026-11-02", "2026-11-09"]);
    expect(s.weeks.at(-1)!.hours).toBeCloseTo(14);
    expect(s.hoursThisMonth).toBeCloseTo(14);
  });
});
