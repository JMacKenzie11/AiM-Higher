import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dataBlocks } from "./guidance-blocks";

// NOTHING LOST, NOTHING LEAKED (Jason, 2026-11-26: "How do we make sure
// we don't screw anything up?"). The strengths guidance moved out of
// leadership-coach.md to ride with its block. (Memory had guidance of
// its own until coach memory was removed on 2026-12-07.) Every rule that
// moved must still reach Aimee whenever its block is there, a
// conversation without the block gets none of it, and the rules that
// must hold with no block at all stay in the base.

const base = readFileSync("prompts/leadership-coach.md", "utf8");
const guidance = {
  strengths: readFileSync("prompts/guidance/strengths.md", "utf8").trim(),
};

// One line from each rule that moved, as it read in the base before.
const MOVED_STRENGTHS = [
  "The generative question is \"which of your strengths, applied deliberately, would move this?\"",
  "Pay particular attention to capable-but-draining strengths.",
  "Read the competence and energy pairs together.",
  "In about mode, help the leader see the team member's strengths as design material",
  "Never treat strengths as a box the person must stay inside",
  "If strengths data is marked incomplete or unavailable, say so when it becomes relevant",
];
// Rules that must hold even when there is no block: never moved.
const STAYS_IN_BASE = [
  "You do not see earlier conversations, and nothing from one is kept for the next.",
  "never invent, infer or guess their strengths",
];

const STRENGTHS = "<strengths_context>\n- Top strengths: Focus\n</strengths_context>";

describe("guidance that comes with its data", () => {
  it("keeps the no-block rules in the base", () => {
    for (const line of STAYS_IN_BASE) expect(base).toContain(line);
  });

  it("says each moved rule once, in its guidance file, and not in the base", () => {
    for (const line of MOVED_STRENGTHS) {
      expect(guidance.strengths).toContain(line);
      expect(base).not.toContain(line);
    }
  });

  it("sends every moved rule when its block is there, right after the block", () => {
    const { strengthsBlock } = dataBlocks({ strengthsContext: STRENGTHS, guidance });
    for (const line of MOVED_STRENGTHS) expect(strengthsBlock).toContain(line);
    expect(strengthsBlock.startsWith(STRENGTHS)).toBe(true);
  });

  it("sends none of it without the block", () => {
    expect(dataBlocks({ strengthsContext: null, guidance })).toEqual({ strengthsBlock: "" });
  });

  it("leaves no memory tool or block in Aimee's instructions", () => {
    for (const gone of ["memory_lookup", "remember_this", "<coach_memory>"]) expect(base).not.toContain(gone);
  });
});
