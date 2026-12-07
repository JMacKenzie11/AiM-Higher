// What a plan item's percent is (decision 2a of the accuracy plan,
// Jason 2026-12-07: "rename it to say what it is").
//
// The percent on a priority, goal and focus area comes from the
// priority_progress, annual_goal_progress and sfa_progress views. It
// was labelled "done", and Aimee read it as `progress_pct`, so both
// people and Aimee took it for how much of the work is finished. It
// is not: it is how many of the commitments made under the item were
// kept. A goal's figure also covers every quarter while the plan page
// shows only this quarter's priorities, which is why a goal can read
// 40% above priorities all at 90%.
//
// One sentence per level, so the page's tooltip and Aimee's tool say
// the same thing.

export const COMMITMENTS_KEPT = {
  name: "Commitments kept",
  // The short label beside the number.
  label: "commitments kept",
  priority:
    // As priority_progress counts (0342): a recurring commitment's
    // resolved weeks each count; parked, deleted and closed-with-the-
    // issue commitments do not.
    "commitments kept (on time or late) ÷ the commitments under this priority, open ones included, with each week of a recurring commitment counted on its own; parked commitments and those closed with an issue are left out; 100 once the priority is marked complete",
  goal:
    "the average of its priorities' commitments kept (on time or late), across every quarter, not only the one on screen; 100 once the goal is marked complete",
  focusArea:
    "the average of the commitments kept (on time or late) on its goals and on the priorities directly under it; 100 once the focus area is marked complete",
  // The dashboard's Strategic Progress: the focus areas' figures,
  // averaged one each.
  company:
    "The average of your Focus Areas' commitments kept: how many of the commitments made under their goals and priorities were kept, not how much of the work is finished. It covers every quarter, and operational (unlinked) commitments don't count",
} as const;

export function commitmentsKeptLabel(percent: number): string {
  return `${Math.round(percent)}% ${COMMITMENTS_KEPT.label}`;
}
