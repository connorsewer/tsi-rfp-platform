import { daysLeft } from "@/lib/time/zone";
import { isPast } from "./dates";

/** How near a deadline is, for the attention chip (D-288): within this many days it is "soon". */
export const SOON_DAYS = 7;

export type DeadlineKind = "late" | "soon" | "later";

/**
 * D-288, D-290: a deadline as relative time, in calendar days on the deadline's own clock (D-053).
 * Late reads "Late 2 days" (or "Late today" once the moment has gone by on the day itself), soon
 * "Due today" or "Due in 5 days", and anything further "Due in 23 days". Null with no deadline.
 */
export function deadlineState(iso: string | null, timezone?: string | null, now = new Date()): { kind: DeadlineKind; days: number; words: string } | null {
  const days = daysLeft(iso, now, timezone);
  if (days === null) return null;
  if (days < 0) return { kind: "late", days, words: `Late ${Math.abs(days)} ${days === -1 ? "day" : "days"}` };
  if (days === 0) return isPast(iso, now, timezone) ? { kind: "late", days, words: "Late today" } : { kind: "soon", days, words: "Due today" };
  return { kind: days <= SOON_DAYS ? "soon" : "later", days, words: `Due in ${days} ${days === 1 ? "day" : "days"}` };
}
