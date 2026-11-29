// The rhythms loop's geometry (step 4 of the AiMS process): a box with
// four curved arrows running clockwise around it, a label on each side.
// Pure, so the shape can be tested and drawn on the server.

export const LOOP = { width: 360, height: 230, cx: 180, cy: 118, rx: 126, ry: 88 } as const;

// Each arc runs from one label to the next, leaving room for the labels:
// a wider gap at the top and bottom, where the labels sit across the curve.
const ARCS: Array<[number, number]> = [
  [-90 + 24, 0 - 13],
  [0 + 13, 90 - 24],
  [90 + 24, 180 - 13],
  [180 + 13, 270 - 24],
];

export function pointAt(deg: number): { x: number; y: number } {
  const r = (deg * Math.PI) / 180;
  return { x: LOOP.cx + LOOP.rx * Math.cos(r), y: LOOP.cy + LOOP.ry * Math.sin(r) };
}

const f = (n: number) => n.toFixed(1);

export function arcPaths(): string[] {
  return ARCS.map(([a, b]) => {
    const p = pointAt(a);
    const q = pointAt(b);
    return `M${f(p.x)} ${f(p.y)} A${LOOP.rx} ${LOOP.ry} 0 0 1 ${f(q.x)} ${f(q.y)}`;
  });
}

export type LoopLabel = { text: string; x: number; y: number; width: number; annual: boolean };

// Quarterly at the top, right and left; Annual at the bottom.
export function loopLabels(): LoopLabel[] {
  return [
    { deg: -90, text: "Quarterly" },
    { deg: 0, text: "Quarterly" },
    { deg: 90, text: "Annual" },
    { deg: 180, text: "Quarterly" },
  ].map(({ deg, text }) => {
    const { x, y } = pointAt(deg);
    return { text, x, y, width: text.length * 7.6 + 22, annual: text === "Annual" };
  });
}
