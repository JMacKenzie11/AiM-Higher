// Where a focus area, goal or priority opens from a link: /plan with
// its drawer open (Jason, 2026-12-05). The old pages,
// /plan/priority/<id> and the rest, redirect here, so a link in an
// email or an older tab still lands on the item. Plain, so server
// pages and the browser share it.

export type PlanItemKind = "sfa" | "goal" | "priority";

export function planItemHref(kind: PlanItemKind, id: string): string {
  return `/plan?open=${kind}:${id}`;
}
