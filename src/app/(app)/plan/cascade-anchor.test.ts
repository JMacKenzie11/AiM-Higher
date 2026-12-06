import { describe, it, expect } from "vitest";
import { goalAnchorId, sfaAnchorId } from "./cascade-anchor";

describe("cascade anchors", () => {
  it("keeps the two levels in separate namespaces", () => {
    // A goal and a focus area can never collide on the same id even
    // if they somehow shared a uuid.
    const id = "same-id";
    expect(goalAnchorId(id)).not.toBe(sfaAnchorId(id));
  });
});
