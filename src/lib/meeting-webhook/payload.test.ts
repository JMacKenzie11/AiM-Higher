import { describe, expect, it } from "vitest";
import { MEETING_READY_EVENT, meetingReadyPayload, webhookConfig } from "./payload";

describe("webhookConfig", () => {
  it("is off without a URL", () => {
    expect(webhookConfig({})).toBeNull();
    expect(webhookConfig({ MEETING_READY_WEBHOOK_URL: "  " })).toBeNull();
  });
  it("carries the header when both name and key are set", () => {
    expect(
      webhookConfig({
        MEETING_READY_WEBHOOK_URL: "https://hook.example/x",
        MEETING_READY_WEBHOOK_HEADER: "Authorization",
        MEETING_READY_WEBHOOK_KEY: "Bearer k",
      })
    ).toEqual({ url: "https://hook.example/x", header: { name: "Authorization", value: "Bearer k" } });
  });
  it("sends no half header", () => {
    expect(
      webhookConfig({ MEETING_READY_WEBHOOK_URL: "https://hook.example/x", MEETING_READY_WEBHOOK_HEADER: "x-key" })
    ).toEqual({ url: "https://hook.example/x", header: null });
  });
});

describe("meetingReadyPayload", () => {
  it("names the meeting and links its page", () => {
    const p = meetingReadyPayload({
      meetingId: "m1",
      companyId: "c1",
      companyName: "Northside Plumbing",
      meetingTitle: "Weekly",
      meetingDateIso: "2026-11-19",
      origin: "https://www.aims-hq.com",
      now: new Date("2026-11-19T15:00:00Z"),
    });
    expect(p).toEqual({
      event: MEETING_READY_EVENT,
      meeting_id: "m1",
      company_id: "c1",
      company_name: "Northside Plumbing",
      meeting_title: "Weekly",
      meeting_date: "2026-11-19",
      meeting_url: "https://www.aims-hq.com/leadership/meetings/m1",
      analyzed_at: "2026-11-19T15:00:00.000Z",
      score: null,
    });
  });

  it("carries the rubric score's wording for the score video, never the quoted moments", () => {
    const check = (id: string, text: string, moment: string | null) => ({
      id, source: "judge" as const, met: true, na: false, text, moment, agreed: 3, runs: 3,
    });
    const p = meetingReadyPayload({
      meetingId: "m1",
      companyId: "c1",
      companyName: "Northside Plumbing",
      meetingTitle: "Weekly",
      meetingDateIso: "2026-11-19",
      origin: "https://www.aims-hq.com",
      rubric: {
        version: 2,
        total: 23,
        outOf: 30,
        outOfTen: "7.7",
        value: 7.7,
        parts: [
          { key: "connection", name: "Connection", level: 5, wins: [check("a", "Most people shared in the check-in (6 of 6)", "thanks everyone for a big week")], better: [] },
          { key: "updates", name: "Updates and numbers", level: 2, wins: [], better: [check("b", "Flag each off-track number, or move it to Issues (0 of 2 this week).", null)] },
        ],
        checks: [],
        talk: { attendees: 6, engaged: 5, topShare: 0.34 },
        readings: 3,
      },
    });
    expect(p.score).toEqual({
      out_of_ten: "7.7",
      total: 23,
      out_of: 30,
      try_next_week: { step: "Flag each off-track number, or move it to Issues.", part: "Updates and numbers" },
      parts: [
        { name: "Connection", level: 5, went_well: ["Most people shared in the check-in (6 of 6)"], even_better: [] },
        { name: "Updates and numbers", level: 2, went_well: [], even_better: ["Flag each off-track number, or move it to Issues (0 of 2 this week)."] },
      ],
      set_video_with: "set_meeting_score_video",
    });
    expect(JSON.stringify(p)).not.toContain("thanks everyone for a big week");
  });
});
