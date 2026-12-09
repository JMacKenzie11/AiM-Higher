import { addDays } from "@/lib/dates";
import type { Commitment } from "@/lib/types";

// WHICH COMMITMENTS THE COMMITMENTS PAGE SHOWS AS OPEN, as one rule, so
// anything that counts a person's open commitments outside the page
// (the daily reminder, lib/push) counts the same rows the person sees
// when they tap through.
//
// The page reads two windows of week_ending (getCommitmentsPageData):
// the display window, from the open quarter's start (12 weeks back
// without one) to 26 weeks ahead, and the "stranded" open rows from a
// year before that. Together, for an open row: week_ending between the
// stranded floor and the window's end. Deleted and parked rows never
// count.

export type CommitmentsPageWindow = { windowStart: string; windowEnd: string; strandedFloor: string };

export function commitmentsPageWindow(openQuarterStart: string | null, thisFri: string): CommitmentsPageWindow {
  const windowStart = openQuarterStart ?? addDays(thisFri, -84);
  return { windowStart, windowEnd: addDays(thisFri, 26 * 7), strandedFloor: addDays(windowStart, -365) };
}

export function isOpenOnCommitmentsPage(
  c: { status: Commitment["status"] | string; week_ending: string; deleted_at?: string | null; parked_at?: string | null },
  w: CommitmentsPageWindow
): boolean {
  return (
    c.status === "open" &&
    !c.deleted_at &&
    !c.parked_at &&
    c.week_ending >= w.strandedFloor &&
    c.week_ending <= w.windowEnd
  );
}
