import { describe, expect, it } from "vitest";
import { LOOP, arcPaths, loopLabels } from "./rhythm-loop";

describe("the rhythms loop", () => {
  it("draws four arcs, clockwise", () => {
    const paths = arcPaths();
    expect(paths).toHaveLength(4);
    for (const d of paths) expect(d).toMatch(/A126 88 0 0 1 /);
  });

  it("keeps every label inside the drawing", () => {
    for (const l of loopLabels()) {
      expect(l.x - l.width / 2).toBeGreaterThanOrEqual(0);
      expect(l.x + l.width / 2).toBeLessThanOrEqual(LOOP.width);
      expect(l.y - 12).toBeGreaterThanOrEqual(0);
      expect(l.y + 12).toBeLessThanOrEqual(LOOP.height);
    }
  });

  it("has Annual at the bottom and Quarterly on the other three sides", () => {
    const labels = loopLabels();
    expect(labels.filter((l) => l.text === "Quarterly")).toHaveLength(3);
    const annual = labels.find((l) => l.annual)!;
    expect(annual.y).toBeGreaterThan(LOOP.cy);
  });
});
