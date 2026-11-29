import { describe, expect, it } from "vitest";
import { briefInMessage, parseInitiateBrief } from "./phases";

const BLOCK = `WHY: Bringing this group together matters because the team has grown past the owner.
WHAT: People leave owning three choices for the next three years.
AFFIRMATIVE TASK: Coming together to design how we grow without everything flowing through one person.
WHO: Senior leaders, two crew leads,
and the office manager.
IMPORTANT CONTEXT: First planning session in four years.`;

describe("the Initiate brief", () => {
  it("reads each part, including a part that runs over two lines", () => {
    const b = parseInitiateBrief(BLOCK)!;
    expect(b.why).toMatch(/^Bringing this group/);
    expect(b.affirmativeTask).toMatch(/^Coming together/);
    expect(b.who).toBe("Senior leaders, two crew leads,\nand the office manager.");
    expect(b.context).toBe("First planning session in four years.");
  });

  it("is not a brief until why, what, the affirmative task and who are all there", () => {
    expect(parseInitiateBrief("WHY: x\nWHAT: y\nWHO: z")).toBeNull();
  });

  it("takes bold labels as the agent sometimes writes them", () => {
    const b = parseInitiateBrief("**WHY:** a\n**WHAT:** b\n**AFFIRMATIVE TASK:** c\n**WHO:** d")!;
    expect(b).toMatchObject({ why: "a", what: "b", affirmativeTask: "c", who: "d" });
  });

  it("finds the brief inside a reply", () => {
    const msg = `Here it is.\n\n\`\`\`workshop_brief\n${BLOCK}\n\`\`\`\n\nDoes this capture it?`;
    expect(briefInMessage(msg)?.what).toMatch(/three choices/);
    expect(briefInMessage("No brief here.")).toBeNull();
  });
});
