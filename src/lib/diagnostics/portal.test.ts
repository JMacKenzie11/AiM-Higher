import { describe, expect, it } from "vitest";
import { portalModel, type PortalBotData, type PortalTaskData } from "./portal";

const now = new Date("2026-11-15T00:00:00Z");
const task = (over: Partial<PortalTaskData>): PortalTaskData => ({
  id: "t1",
  name: "Expired property lookup",
  category: null,
  hours_saved: 7,
  status: "deployed",
  deployed_on: "2026-11-01",
  bot_ids: ["b1"],
  ...over,
});
const bot = (over: Partial<PortalBotData>): PortalBotData => ({
  id: "b1",
  run_every: "week",
  hourly_rate: 50,
  currency: "USD",
  created_at: "2026-11-01T00:00:00Z",
  runs: [{ ran_at: "2026-11-14T08:00:00Z", result: "worked" }],
  ...over,
});

describe("portalModel", () => {
  it("adds up hours and money from deployed tasks, and lists what is coming", () => {
    const m = portalModel(
      [task({}), task({ id: "t2", name: "Skip trace", status: "building", deployed_on: null, hours_saved: 10, bot_ids: [] }), task({ id: "t3", name: "Social posts", status: "requirements", deployed_on: null, hours_saved: 6, bot_ids: [] })],
      [bot({})],
      now
    );
    expect(m.savings.hours).toBeCloseTo(14);
    expect(m.savings.money).toBeCloseTo(700);
    expect(m.live.map((t) => t.name)).toEqual(["Expired property lookup"]);
    expect(m.live[0].running).toBe(true);
    expect(m.coming.map((t) => t.name)).toEqual(["Skip trace", "Social posts"]);
    expect(m.savings.hoursPerWeekComing).toBe(16);
    expect(m.banner).toBeNull();
  });

  it("says a task has stopped, by its name, when all its bots have", () => {
    const m = portalModel([task({})], [bot({ run_every: "day", runs: [{ ran_at: "2026-11-05T00:00:00Z", result: "worked" }] })], now);
    expect(m.banner).toMatchObject({ tone: "bad", lead: "Expired property lookup has stopped running." });
    expect(m.live[0].running).toBe(false);
  });

  it("says a task needs a look when a bot's last run failed, never why", () => {
    const m = portalModel([task({})], [bot({ runs: [{ ran_at: "2026-11-14T08:00:00Z", result: "failed" }] })], now);
    expect(m.banner).toMatchObject({ tone: "warn", lead: "Expired property lookup needs a look." });
  });

  it("lists each bot with its tasks, status and runs, the ones needing a look first", () => {
    const m = portalModel(
      [task({ bot_ids: ["b1", "b2"] }), task({ id: "t4", name: "Social posts", status: "requirements", deployed_on: null, bot_ids: ["b3"] })],
      [
        bot({ name: "Weekly lookup", runs: [{ ran_at: "2026-11-14T08:00:00Z", result: "worked" }, { ran_at: "2026-11-10T08:00:00Z", result: "worked" }, { ran_at: "2026-11-07T08:00:00Z", result: "worked" }] }),
        bot({ id: "b2", name: "Daily lookup", run_every: "day", runs: [{ ran_at: "2026-11-05T00:00:00Z", result: "worked" }] }),
        bot({ id: "b3", name: "Posts bot", runs: [] }),
      ],
      now
    );
    expect(m.bots.map((b) => [b.name, b.label])).toEqual([
      ["Daily lookup", "Stopped"],
      ["Weekly lookup", "Running well"],
      ["Posts bot", "Not live yet"],
    ]);
    const weekly = m.bots[1];
    expect(weekly).toMatchObject({ runEvery: "At least once a week", tasks: ["Expired property lookup"], lastRunAt: "2026-11-14T08:00:00Z", lastFailed: false, runsThisWeek: 2, line: null });
    expect(m.bots[0].line).toMatch(/hours aren't being counted/);
    expect(weekly.firstRanOn).toBe("2026-11-07");
    expect(m.bots[2]).toMatchObject({ tasks: ["Social posts"], firstRanOn: null, lastRunAt: null, runsThisWeek: 0 });
  });

  it("says a failed last run needs a look, never why, and names an unnamed bot Bot", () => {
    const m = portalModel([task({})], [bot({ name: null, runs: [{ ran_at: "2026-11-14T08:00:00Z", result: "failed" }] })], now);
    expect(m.bots[0]).toMatchObject({ name: "Bot", label: "Needs attention", lastFailed: true, line: "Its last run didn't finish. We've been alerted." });
  });

  it("takes the first run from the day set on the bot when it is earlier than any recorded run", () => {
    const set = portalModel([task({})], [bot({ first_ran_on: "2026-11-02" })], now);
    expect(set.bots[0]).toMatchObject({ firstRanOn: "2026-11-02", lastRunAt: "2026-11-14T08:00:00Z" });
    const later = portalModel([task({})], [bot({ first_ran_on: "2026-11-20" })], now);
    expect(later.bots[0].firstRanOn).toBe("2026-11-14");
    const none = portalModel([task({})], [bot({ first_ran_on: "2026-11-02", runs: [] })], now);
    expect(none.bots[0]).toMatchObject({ firstRanOn: "2026-11-02", lastRunAt: null });
  });
});
