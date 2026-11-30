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
});
