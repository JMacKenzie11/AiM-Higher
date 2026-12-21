import { describe, expect, it } from "vitest";
import { chunkPath, keyterms, sweepAction, transcriptText, type SweepRow } from "./format";

describe("transcriptText", () => {
  it("writes one timed line per speaker turn", () => {
    expect(
      transcriptText(
        [
          { speaker: "A", text: " Let's start with the check-in. ", start: 0, end: 2000 },
          { speaker: "B", text: "I closed the Benson deal.", start: 3_723_000, end: 3_725_000 },
        ],
        "ignored"
      )
    ).toBe("[00:00:00] Speaker A: Let's start with the check-in.\n[01:02:03] Speaker B: I closed the Benson deal.");
  });

  it("skips empty turns and falls back to the plain text when there are none", () => {
    expect(transcriptText([{ speaker: "A", text: "  ", start: 0, end: 1 }], "  hello  ")).toBe("hello");
    expect(transcriptText([], "")).toBe("");
  });
});

describe("keyterms", () => {
  it("keeps the company, people and spellings once each, in that order", () => {
    expect(
      keyterms({ companyName: "Geo-Sci", people: ["Jeff Bouwman", "jeff bouwman", "A"], spellings: ["Geo-Sci", "Kenai"] })
    ).toEqual(["Geo-Sci", "Jeff Bouwman", "Kenai"]);
  });

  it("drops terms over six words and stops at 1000", () => {
    expect(keyterms({ companyName: null, people: ["one two three four five six seven"], spellings: [] })).toEqual([]);
    const many = Array.from({ length: 1500 }, (_, i) => `Person ${i}`);
    expect(keyterms({ companyName: null, people: many, spellings: [] })).toHaveLength(1000);
  });
});

describe("chunkPath", () => {
  it("pads the minute so a listing sorts in order", () => {
    expect(chunkPath("c", "r", 7)).toBe("c/r/0007");
  });
});

describe("sweepAction", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const row = (over: Partial<SweepRow>): SweepRow => ({
    status: "recording",
    provider_id: null,
    chunk_count: 3,
    attempts: 0,
    audio_deleted: false,
    updated_at: ago(0),
    ...over,
  });

  it("leaves a live recording alone and finishes one abandoned for half an hour", () => {
    expect(sweepAction(row({ updated_at: ago(5) }), now)).toBeNull();
    expect(sweepAction(row({ updated_at: ago(31) }), now)).toBe("finish");
    expect(sweepAction(row({ updated_at: ago(31), chunk_count: 0 }), now)).toBe("discard");
  });

  it("resubmits a stalled submission, then gives up", () => {
    expect(sweepAction(row({ status: "transcribing", updated_at: ago(2) }), now)).toBeNull();
    expect(sweepAction(row({ status: "transcribing", updated_at: ago(6) }), now)).toBe("submit");
    expect(sweepAction(row({ status: "transcribing", updated_at: ago(6), attempts: 3 }), now)).toBe("fail");
    expect(sweepAction(row({ status: "transcribing", provider_id: "t1" }), now)).toBe("poll");
  });

  it("retries a stuck save", () => {
    expect(sweepAction(row({ status: "saving", updated_at: ago(10) }), now)).toBeNull();
    expect(sweepAction(row({ status: "saving", updated_at: ago(16) }), now)).toBe("retry-save");
  });

  it("deletes audio that should be gone: at once when done or discarded, a week after a failure", () => {
    expect(sweepAction(row({ status: "done" }), now)).toBe("delete-audio");
    expect(sweepAction(row({ status: "done", audio_deleted: true }), now)).toBeNull();
    expect(sweepAction(row({ status: "discarded" }), now)).toBe("delete-audio");
    expect(sweepAction(row({ status: "failed", updated_at: ago(60) }), now)).toBeNull();
    expect(sweepAction(row({ status: "failed", updated_at: ago(8 * 24 * 60) }), now)).toBe("delete-audio");
  });
});
