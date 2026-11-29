import { describe, it, expect } from "vitest";
import { fadeWords } from "./fade-words";

describe("fadeWords", () => {
  it("wraps each word of running text and leaves code alone", () => {
    const tree = {
      type: "root",
      children: [
        { type: "element", tagName: "p", children: [{ type: "text", value: "Two slipped" }] },
        { type: "element", tagName: "pre", children: [{ type: "element", tagName: "code", children: [{ type: "text", value: "a | b" }] }] },
      ],
    };
    fadeWords("w")()(tree);
    const p = tree.children[0] as { children: { type: string; tagName?: string }[] };
    expect(p.children.map((c) => c.tagName ?? c.type)).toEqual(["span", "text", "span"]);
    expect(JSON.stringify(tree.children[1])).toContain('"value":"a | b"');
  });
});
