import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => ({ addBreadcrumb: vi.fn() }));
vi.mock("web-push", () => ({ sendNotification: vi.fn() }));

import { runDailyReminders, isReminderHour, localClock } from "./daily-reminder";
import { sendPush } from "./send";
import { fakeDb } from "./fake-db.test-helper";

const VAPID = { publicKey: "pub", privateKey: "priv", subject: "https://aims-hq.com" };
const NY = "America/New_York";
// Wednesday 2026-12-09, 8:05 in New York (13:05 UTC).
const WED_8AM_NY = new Date("2026-12-09T13:05:00Z");

function world(extra: { commitments?: Record<string, unknown>[] } = {}) {
  return fakeDb(
    {
      companies: [{ id: "co", timezone: NY, status: "active", deleted_at: null }],
      profiles: [
        { id: "me", status: "active" },
        { id: "off", status: "active" },
      ],
      push_subscriptions: [
        { id: "s1", profile_id: "me", endpoint: "https://fcm.googleapis.com/fcm/send/phone", p256dh: "k", auth: "a", failure_count: 0 },
        { id: "s2", profile_id: "me", endpoint: "https://web.push.apple.com/laptop", p256dh: "k", auth: "a", failure_count: 0 },
      ],
      quarters: [{ company_id: "co", start_date: "2026-10-01", status: "open" }],
      commitments: extra.commitments ?? [
        { id: "a", company_id: "co", owner_id: "me", description: "Send Q1 forecast to Dana", due_date: "2026-12-09", week_ending: "2026-12-11", status: "open", deleted_at: null, parked_at: null },
        { id: "b", company_id: "co", owner_id: "me", description: "Book supplier call", due_date: "2026-12-08", week_ending: "2026-12-11", status: "open", deleted_at: null, parked_at: null },
        { id: "c", company_id: "co", owner_id: "off", description: "Someone without reminders", due_date: "2026-12-09", week_ending: "2026-12-11", status: "open", deleted_at: null, parked_at: null },
      ],
      push_reminder_runs: [],
      push_log: [],
    },
    { push_reminder_runs: ["profile_id", "kind", "local_date"] }
  );
}

describe("when the reminder goes", () => {
  it("in the 8 o'clock hour, company time, weekdays only", () => {
    expect(isReminderHour(WED_8AM_NY, NY)).toBe(true);
    expect(isReminderHour(new Date("2026-12-09T12:55:00Z"), NY)).toBe(false); // 7:55
    expect(isReminderHour(new Date("2026-12-09T14:00:00Z"), NY)).toBe(false); // 9:00
    expect(isReminderHour(new Date("2026-12-12T13:05:00Z"), NY)).toBe(false); // Saturday
    expect(localClock(WED_8AM_NY, "Pacific/Auckland").date).toBe("2026-12-10");
  });
});

describe("the daily reminder job", () => {
  it("sends one reminder naming both to each of the person's devices, and nobody else", async () => {
    const { client, tables } = world();
    const sent: Array<{ endpoint: string; payload: string }> = [];
    const s = await runDailyReminders(client, { now: WED_8AM_NY, vapid: VAPID, send: async (sub, payload) => (sent.push({ endpoint: sub.endpoint, payload }), { statusCode: 201, body: "", headers: {} }) });
    expect(s).toMatchObject({ companies: 1, people: 1, sent: 2, failed: 0 });
    expect(new Set(sent.map((x) => x.endpoint))).toEqual(new Set(["https://fcm.googleapis.com/fcm/send/phone", "https://web.push.apple.com/laptop"]));
    const msg = JSON.parse(sent[0].payload);
    expect(msg.body).toBe("Due today: Send Q1 forecast to Dana. Still open from yesterday: Book supplier call.");
    expect(msg.url).toBe("/commitments?owner=me&company=co");
    expect(msg.tag).toBe("aims-reminder");
    expect(tables.push_log).toHaveLength(2);
    expect(JSON.stringify(tables.push_log)).not.toMatch(/forecast|supplier/);
  });

  it("a second run the same day sends nothing", async () => {
    const { client } = world();
    const send = vi.fn(async () => ({ statusCode: 201, body: "", headers: {} }));
    await runDailyReminders(client, { now: WED_8AM_NY, vapid: VAPID, send });
    const again = await runDailyReminders(client, { now: new Date("2026-12-09T13:35:00Z"), vapid: VAPID, send });
    expect(send).toHaveBeenCalledTimes(2);
    expect(again).toMatchObject({ people: 0, sent: 0, alreadySent: 1 });
  });

  it("names only today's once yesterday's is done", async () => {
    const { client, tables } = world();
    (tables.commitments.find((r) => r.id === "b") as Record<string, unknown>).status = "kept_on_time";
    const sent: string[] = [];
    await runDailyReminders(client, { now: WED_8AM_NY, vapid: VAPID, send: async (_s, p) => (sent.push(p), { statusCode: 201, body: "", headers: {} }) });
    expect(JSON.parse(sent[0]).body).toBe("Due today: Send Q1 forecast to Dana.");
    expect(JSON.parse(sent[0]).url).toBe("/commitments?open=a&company=co");
  });

  it("sends nothing outside the hour, on a weekend, or to someone with reminders off", async () => {
    const send = vi.fn(async () => ({ statusCode: 201, body: "", headers: {} }));
    expect((await runDailyReminders(world().client, { now: new Date("2026-12-09T15:00:00Z"), vapid: VAPID, send })).companies).toBe(0);
    expect((await runDailyReminders(world().client, { now: new Date("2026-12-12T13:05:00Z"), vapid: VAPID, send })).companies).toBe(0);
    const { client, tables } = world();
    tables.push_subscriptions = [];
    await runDailyReminders(client, { now: WED_8AM_NY, vapid: VAPID, send });
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when nothing is due today or left from yesterday", async () => {
    const { client } = world({
      commitments: [{ id: "x", company_id: "co", owner_id: "me", description: "Next week", due_date: "2026-12-16", week_ending: "2026-12-18", status: "open", deleted_at: null, parked_at: null }],
    });
    const send = vi.fn();
    const s = await runDailyReminders(client, { now: WED_8AM_NY, vapid: VAPID, send });
    expect(s.nothingToSay).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("sending to a person's devices", () => {
  const fail = (statusCode: number) => Object.assign(new Error(`status ${statusCode}`), { statusCode });

  it("deletes a device the push service no longer knows (404 or 410)", async () => {
    const { client, tables } = world();
    const r = await sendPush(client, "me", "test", { title: "t", body: "b", url: "/" }, { vapid: VAPID, send: async (sub) => { if (sub.endpoint.endsWith("phone")) throw fail(410); return { statusCode: 201, body: "", headers: {} }; } });
    expect(r).toEqual({ sent: 1, gone: 1, failed: 0 });
    expect(tables.push_subscriptions.map((s) => s.id)).toEqual(["s2"]);
  });

  it("retries a 5xx or a timeout once, then counts a failure", async () => {
    const { client, tables } = world();
    let calls = 0;
    const r = await sendPush(client, "me", "test", { title: "t", body: "b", url: "/" }, { vapid: VAPID, send: async (sub) => { if (sub.endpoint.endsWith("phone")) { calls++; throw fail(503); } return { statusCode: 201, body: "", headers: {} }; } });
    expect(calls).toBe(2);
    expect(r).toEqual({ sent: 1, gone: 0, failed: 1 });
    expect(tables.push_subscriptions.find((s) => s.id === "s1")?.failure_count).toBe(1);
    expect(tables.push_subscriptions.find((s) => s.id === "s2")?.last_success_at).toBeTruthy();
  });

  it("does not retry a 4xx other than gone", async () => {
    const { client } = world();
    let calls = 0;
    const r = await sendPush(client, "me", "test", { title: "t", body: "b", url: "/" }, { vapid: VAPID, send: async () => { calls++; throw fail(400); } });
    expect(calls).toBe(2); // one per device, no retry
    expect(r.failed).toBe(2);
  });

  it("never calls an endpoint that is not a browser push service, and removes it", async () => {
    const { client, tables } = world();
    tables.push_subscriptions[0].endpoint = "https://169.254.169.254/latest/meta-data";
    const called: string[] = [];
    const r = await sendPush(client, "me", "test", { title: "t", body: "b", url: "/" }, { vapid: VAPID, send: async (sub) => (called.push(sub.endpoint), { statusCode: 201, body: "", headers: {} }) });
    expect(called).toEqual(["https://web.push.apple.com/laptop"]);
    expect(r).toEqual({ sent: 1, gone: 1, failed: 0 });
    expect(tables.push_subscriptions.map((s) => s.id)).toEqual(["s2"]);
  });

  it("refuses to run without the keys", async () => {
    await expect(sendPush(world().client, "me", "test", { title: "t", body: "b", url: "/" }, { vapid: null })).rejects.toThrow(/VAPID/);
  });
});
