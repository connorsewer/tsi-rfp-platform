import { daysLeft, readInstant, teamZone } from "@/lib/time/zone";
import { isPast } from "./dates";
import { isDone } from "./lifecycle";
import { DAY_MS } from "@/lib/time/day";

/** How near a deadline is, for the attention chip (D-288): within this many days it is "soon". */
export const SOON_DAYS = 7;

export type DeadlineKind = "late" | "soon" | "later";

/**
 * D-288, D-332: the one way the app says a date has gone by. Every page reads it, so a late thing is "Late 7 days"
 * everywhere, never "Overdue", "past due" or "deadline was". Zero days is "Late today".
 */
export function lateWords(days: number): string {
  const n = Math.abs(days);
  return n === 0 ? "Late today" : `Late ${n} ${n === 1 ? "day" : "days"}`;
}

/**
 * D-355: a step's own due moment (a Today act, an RFP's next step, the intake queue) on the team's clock, the way Today
 * reads it: the late words once it has gone by ("Late 38 days"; "Late today" once the moment has passed on the day itself),
 * else null. One reader, so a late step reads late on every page that shows it.
 */
export function stepLateWords(dueAt: string | null | undefined, now: Date): string | null {
  if (!dueAt) return null;
  const days = daysLeft(new Date(dueAt), now, teamZone());
  if (days === null) return null;
  return days < 0 || (days === 0 && Date.parse(dueAt) <= now.getTime()) ? lateWords(days) : null;
}

/** D-355: intake work is due this many days after an item arrives (Today's "Decide 4 intake items" and Intake's count line). */
export const INTAKE_DUE_DAYS = 2;
export const intakeDueAt = (received: string): string => new Date(new Date(received).getTime() + INTAKE_DUE_DAYS * DAY_MS).toISOString();

/**
 * D-288, D-290: a deadline as relative time, in calendar days on the deadline's own clock (D-053).
 * Late reads "Late 2 days" (or "Late today" once the moment has gone by on the day itself), soon
 * "Due today" or "Due in 5 days", and anything further "Due in 23 days". Null with no deadline.
 * Any due date reads it (an RFP's deadline, a task, an expert question, a milestone), so late and due are said one way.
 */
export function deadlineState(iso: string | null, timezone?: string | null, now = new Date()): { kind: DeadlineKind; days: number; words: string } | null {
  const days = daysLeft(iso, now, timezone);
  return days === null ? null : stateOfDays(days, isPast(iso, now, timezone));
}

/**
 * The state of a counted deadline: `days` calendar days left on its clock, and whether its moment has `passed` (which splits the
 * day itself: "Due today" before, "Late today" after). For a count already made, such as one a go/no-go version froze.
 */
export function stateOfDays(days: number, passed: boolean): { kind: DeadlineKind; days: number; words: string } {
  if (days < 0 || (days === 0 && passed)) return { kind: "late", days, words: lateWords(days) };
  if (days === 0) return { kind: "soon", days, words: "Due today" };
  return { kind: days <= SOON_DAYS ? "soon" : "later", days, words: `Due in ${days} ${days === 1 ? "day" : "days"}` };
}

/**
 * D-332: the due-soon window every count reads (RFPs' "Due in 3 days", Insights' "Due in 30 days"). True only for a
 * moment still ahead and inside the window: late is never "due soon".
 */
export function dueWithin(iso: string | null, timezone: string | null | undefined, now: Date, hours: number): boolean {
  const at = readInstant(iso, timezone);
  if (!at) return false;
  const left = at.getTime() - now.getTime();
  return left > 0 && left < hours * 3_600_000;
}

/**
 * D-332 (D-304's rule, everywhere): an RFP's expert questions are still live, so they count as waiting and can be late,
 * only while the RFP is open and before its deadline. Once the deadline has gone by, or the RFP is sent or closed,
 * an open question no longer holds anything up: it stays on the RFP's own pages, without a late mark.
 */
export function asksLive(rfp: { lifecycle_state: string | null; submission_deadline: string | null; submission_timezone?: string | null }, now: Date): boolean {
  if (!rfp.lifecycle_state || isDone(rfp.lifecycle_state)) return false;
  const at = readInstant(rfp.submission_deadline, rfp.submission_timezone);
  return !at || at.getTime() > now.getTime();
}
