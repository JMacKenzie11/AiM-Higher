// The /plan cascade can be linked to BY ROW: /plan#goal-<id> opens the
// way to that goal's row and scrolls to it (PlanCascadeController).
// The cascade renders these ids on its rows.

export function sfaAnchorId(sfaId: string): string {
  return `sfa-${sfaId}`;
}

export function goalAnchorId(goalId: string): string {
  return `goal-${goalId}`;
}
