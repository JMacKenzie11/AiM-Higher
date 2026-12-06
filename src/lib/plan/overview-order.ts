// The order commitments run down a priority on the plan's Overview
// (PlanOverview, Jason 2026-12-06).
//
// Earliest due date first; the order they were made breaks a tie.
// Sorted here rather than trusted from the fetch, which groups by
// priority for Details and promises nothing about the order within.
export function byDueDate<T extends { due_date: string; created_at: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    a.due_date !== b.due_date
      ? a.due_date < b.due_date ? -1 : 1
      : a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
  );
}
