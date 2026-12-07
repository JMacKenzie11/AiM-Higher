import { describe, expect, it } from "vitest";
import { choosePanelConversation, isOwnPanelConversation, type PanelCandidate } from "./panel-open";

const own: PanelCandidate = {
  id: "c1",
  createdBy: "me",
  companyId: "co",
  origin: "panel",
  mode: "general",
  archived: false,
  practiceId: null,
};

describe("isOwnPanelConversation", () => {
  it("accepts the person's own plain panel conversation in this company", () => {
    expect(isOwnPanelConversation(own, "me", "co")).toBe(true);
  });
  it.each([
    ["someone else's", { createdBy: "them" }],
    ["another company's", { companyId: "other" }],
    ["one started on the Aimee page", { origin: "page" }],
    ["one about a person", { mode: "subject" }],
    ["an archived one", { archived: true }],
    ["an agent's", { practiceId: "debrief" }],
  ])("refuses %s", (_label, change) => {
    expect(isOwnPanelConversation({ ...own, ...change }, "me", "co")).toBe(false);
  });
});

describe("choosePanelConversation", () => {
  it("carries on with the conversation this tab was in", () => {
    expect(
      choosePanelConversation({ continued: { id: "here" }, latest: { id: "old" }, latestHasTurns: true })
    ).toEqual({ kind: "continue", id: "here" });
  });
  it("starts a new one on a new visit when the last one has been used", () => {
    expect(choosePanelConversation({ continued: null, latest: { id: "old" }, latestHasTurns: true })).toEqual({
      kind: "new",
    });
  });
  it("reuses an empty one rather than adding another", () => {
    expect(choosePanelConversation({ continued: null, latest: { id: "blank" }, latestHasTurns: false })).toEqual({
      kind: "reuse-empty",
      id: "blank",
    });
  });
  it("starts a new one when there has never been one", () => {
    expect(choosePanelConversation({ continued: null, latest: null, latestHasTurns: false })).toEqual({ kind: "new" });
  });
});
