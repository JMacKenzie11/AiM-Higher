import { describe, expect, it } from "vitest";
import { expectedSpeakers, isRecordedMeeting } from "./check-in";
import { checkedInBlock } from "./speakers";

describe("isRecordedMeeting", () => {
  it("is a team meeting recorded on Run meeting, nothing else", () => {
    expect(isRecordedMeeting({ provider_file_id: "recording:abc", kind: "team" })).toBe(true);
    expect(isRecordedMeeting({ provider_file_id: "recording:abc", kind: "coaching" })).toBe(false);
    expect(isRecordedMeeting({ provider_file_id: "upload:abc", kind: "team" })).toBe(false);
    expect(isRecordedMeeting({ provider_file_id: "1AbCdriveId", kind: "team" })).toBe(false);
  });
});

describe("expectedSpeakers", () => {
  it("expects two up to everyone ticked plus two", () => {
    expect(expectedSpeakers(6)).toEqual({ min: 2, max: 8 });
    expect(expectedSpeakers(2)).toEqual({ min: 2, max: 4 });
  });
  it("leaves it to AssemblyAI when fewer than two were ticked", () => {
    expect(expectedSpeakers(1)).toBeNull();
    expect(expectedSpeakers(0)).toBeNull();
  });
});

describe("checkedInBlock", () => {
  it("lists each person once and says the list narrows, never limits", () => {
    const block = checkedInBlock(["Kyle Carey", " Andy Hunt ", "Kyle Carey", ""]);
    expect(block).toContain("<checked_in>");
    expect(block.match(/- Kyle Carey/g)).toHaveLength(1);
    expect(block).toContain("- Andy Hunt");
    expect(block).toMatch(/not on this list can still have been there/);
  });
  it("is nothing when nobody was ticked", () => {
    expect(checkedInBlock([])).toBe("");
    expect(checkedInBlock(undefined)).toBe("");
  });
});
