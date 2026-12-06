import { describe, expect, it } from "vitest";
import { byDueDate } from "./overview-order";

const row = (id: string, due_date: string, created_at: string) => ({ id, due_date, created_at });

describe("byDueDate", () => {
  it("puts the earliest due date first, kept and open alike", () => {
    const rows = [row("c", "2026-12-20", "2026-11-01"), row("a", "2026-10-03", "2026-11-03"), row("b", "2026-11-14", "2026-10-01")];
    expect(byDueDate(rows).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("breaks a tie by the order they were made", () => {
    const rows = [row("late", "2026-12-04", "2026-11-20T10:00:00Z"), row("early", "2026-12-04", "2026-11-02T10:00:00Z")];
    expect(byDueDate(rows).map((r) => r.id)).toEqual(["early", "late"]);
  });

  it("leaves the list it was given alone", () => {
    const rows = [row("b", "2026-12-02", "x"), row("a", "2026-12-01", "x")];
    byDueDate(rows);
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
  });
});
