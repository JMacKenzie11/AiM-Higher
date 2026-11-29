// WORDS FADE IN AS AIMEE WRITES THEM (Jason, 2026-11-29).
//
// A rehype plugin for the reply while it streams: every word of running
// text becomes its own span with a short fade. React keeps the spans it
// already drew (the tree only grows at the end), so only new words
// fade. Code and card fences are left alone: a card reads its block's
// text, and splitting it would break that. Off once the reply is done,
// so a saved reply is plain text.

type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};

const SKIP = new Set(["pre", "code"]);

export function fadeWords(className: string) {
  return () => (tree: Node) => {
    walk(tree, className);
  };
}

function walk(node: Node, className: string): void {
  if (!node.children) return;
  const next: Node[] = [];
  for (const child of node.children) {
    if (child.type === "element" && child.tagName && SKIP.has(child.tagName)) {
      next.push(child);
    } else if (child.type === "text" && typeof child.value === "string") {
      for (const part of child.value.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) next.push({ type: "text", value: part });
        else
          next.push({
            type: "element",
            tagName: "span",
            properties: { className: [className] },
            children: [{ type: "text", value: part }],
          });
      }
    } else {
      walk(child, className);
      next.push(child);
    }
  }
  node.children = next;
}
