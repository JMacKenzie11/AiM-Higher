import { describe, expect, it } from "vitest";
import { howToVideoBlock, matchHowToVideo, splitHowToVideos, type HowToVideoEntry } from "./videos";

const ADD: HowToVideoEntry = {
  task_key: "commitments.add",
  title: "Add a commitment",
  roles: [],
  match_phrases: ["add a commitment", "new commitment", "create a commitment", "log a commitment"],
};
const CLOSE: HowToVideoEntry = {
  task_key: "commitments.close-out",
  title: "Close out a commitment",
  roles: [],
  match_phrases: ["close out a commitment", "mark a commitment kept", "mark kept"],
};
const ADMIN_ONLY: HowToVideoEntry = {
  task_key: "people.invite",
  title: "Invite someone",
  roles: ["company_admin"],
  match_phrases: ["invite someone", "add a person"],
};
const ALL = [ADD, CLOSE, ADMIN_ONLY];

describe("matchHowToVideo", () => {
  it("finds the task in the way people ask", () => {
    expect(matchHowToVideo("how do I add a commitment", "team_member", ALL)?.task_key).toBe("commitments.add");
    expect(matchHowToVideo("Add commitments?", "team_member", ALL)?.task_key).toBe("commitments.add");
    expect(matchHowToVideo("create a new commitment for next week", "team_member", ALL)?.task_key).toBe("commitments.add");
    expect(matchHowToVideo("mark a commitment as kept", "team_member", ALL)?.task_key).toBe("commitments.close-out");
  });

  it("says nothing when the question is about something else", () => {
    expect(matchHowToVideo("what does follow-through rate mean", "team_member", ALL)).toBeNull();
    expect(matchHowToVideo("commitment", "team_member", ALL)).toBeNull();
    expect(matchHowToVideo("", "team_member", ALL)).toBeNull();
    expect(matchHowToVideo("how do I", "team_member", ALL)).toBeNull();
  });

  it("keeps a video to the roles it is for", () => {
    expect(matchHowToVideo("invite someone", "team_member", ALL)).toBeNull();
    expect(matchHowToVideo("invite someone", "company_admin", ALL)?.task_key).toBe("people.invite");
  });

  it("prefers the most specific phrase", () => {
    const vague: HowToVideoEntry = { task_key: "commitments.page", title: "The Commitments page", roles: [], match_phrases: ["commitment"] };
    expect(matchHowToVideo("add a commitment", "team_member", [vague, ADD])?.task_key).toBe("commitments.add");
  });
});

describe("splitHowToVideos", () => {
  it("takes the block out and keeps the text", () => {
    const out = splitHowToVideos(`${howToVideoBlock("commitments.add")}Press **Add a commitment**.`);
    expect(out).toEqual({ keys: ["commitments.add"], text: "Press **Add a commitment**." });
  });

  it("finds a block anywhere, once, and drops one that is not a task key", () => {
    const out = splitHowToVideos("Here.\n\n```how_to_video\ncommitments.add\n```\nMore.\n```how_to_video\ncommitments.add\n```\n```how_to_video\n<script>\n```\n");
    expect(out.keys).toEqual(["commitments.add"]);
    expect(out.text).not.toContain("how_to_video");
  });

  it("leaves a reply without one alone", () => {
    expect(splitHowToVideos("Just text.")).toEqual({ keys: [], text: "Just text." });
  });
});
