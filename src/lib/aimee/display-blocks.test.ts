import { describe, it, expect } from "vitest";
import { parseQuickReplies, parseRecords, toneOf } from "./display-blocks";

describe("parseQuickReplies", () => {
  it("takes up to three short, distinct lines", () => {
    expect(parseQuickReplies("The 2 slipped commitments\n- Revenue\n\"Something else\"\nrevenue\nA fourth"))
      .toEqual(["The 2 slipped commitments", "Revenue", "Something else"]);
  });
  it("drops a line too long to be a button", () => {
    expect(parseQuickReplies("x".repeat(61) + "\nShort")).toEqual(["Short"]);
  });
  it("is empty while nothing has arrived", () => {
    expect(parseQuickReplies("")).toEqual([]);
  });
});

describe("parseRecords", () => {
  it("reads name | status lines and skips the rest", () => {
    expect(parseRecords("Send revised quote | 3 days late\nno bar here\nMonthly revenue | $41.2k of $45k\nHire lead | Done")).toEqual([
      { name: "Send revised quote", status: "3 days late", tone: "behind" },
      { name: "Monthly revenue", status: "$41.2k of $45k", tone: "neutral" },
      { name: "Hire lead", status: "Done", tone: "good" },
    ]);
  });
  it("needs both a name and a status", () => {
    expect(parseRecords("| late\nName |")).toEqual([]);
  });
});

describe("toneOf", () => {
  it("reads behind before good, so 'not on track yet... behind' stays behind", () => {
    expect(toneOf("behind, was on track")).toBe("behind");
    expect(toneOf("On track")).toBe("good");
    expect(toneOf("Due Friday")).toBe("neutral");
  });
});
