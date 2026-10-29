import { z } from "zod";
import { weekdayMonthDay } from "@/lib/format/date";
import { shownZone } from "@/lib/time/request-zone";
import { TSI_ZONE, dayInZone, endOfDayIn, teamZone, timeInZone, zoneLabel } from "@/lib/time/zone";

/**
 * D-300. When an expert ask is due, picked as it goes out. Every choice is a day: "Tomorrow", "In 2 days",
 * "In 3 days" (calendar days after today on the team's clock) or a picked day, and each ends at the end of
 * that day on TSI's clock, the same as a due date moved later (D-164). The usual choice is the policy's
 * days, so a send nobody touches is due when it was before, at the end of that day.
 */
export const DUE_IN_DAYS = [1, 2, 3] as const;

/** The day `days` calendar days after today on the team's clock, as YYYY-MM-DD. */
export function dayAfter(days: number, now: Date = new Date(), zone: string = teamZone()): string {
  const d = new Date(`${dayInZone(now, zone)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The due moment for a day: the end of it on TSI's clock. */
export const dueAtFor = (day: string): string => endOfDayIn(day);

/** The usual due moment, when nobody picks a day: the end of the day the policy's days away. */
export const usualDueAt = (days: number, now: Date = new Date()): string => dueAtFor(dayAfter(days, now));

/** Why a picked day can't be the due day, or null when it can. */
export function dueRefusal(day: string, now: Date = new Date()): string | null {
  // A real day only: 2026-02-31 doesn't read back as itself.
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T12:00:00Z`) : null;
  if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return "Choose a due date.";
  // The day ends on TSI's clock, so late on a Central evening today has already ended there.
  return Date.parse(dueAtFor(day)) <= now.getTime() ? "Pick today or a later day." : null;
}

/** The first day that can still be due: today on TSI's clock, where the day ends. */
export const firstDueDay = (now: Date = new Date()): string => dayInZone(now, TSI_ZONE);

/** "In 3 days" counts from today: "Tomorrow", "In 2 days". */
export const inDays = (days: number): string => (days === 1 ? "Tomorrow" : `In ${days} days`);

const endOfDay = (iso: string) => timeInZone(new Date(iso), TSI_ZONE) === "23:59:00";

/**
 * The one way a due moment is said, on the send, on Expert questions, on the expert's page and in the email:
 * "the end of Tue, Oct 27, Eastern time". A due with a time of its own (one set before D-300) says the time
 * in the reader's zone: "Tue, Oct 27, 1:10 PM Central time".
 */
export function dueWords(iso: string, zone: string = shownZone()): string {
  if (endOfDay(iso)) return `the end of ${weekdayMonthDay(iso, TSI_ZONE)}, ${zoneLabel(TSI_ZONE)} time`;
  const time = new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone });
  return `${weekdayMonthDay(iso, zone)}, ${time} ${zoneLabel(zone)} time`;
}

/** The `due` input the three send acts share, so Ask picks the day the dialogs do. */
export const dueInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Choose a due date." })
  .nullish()
  .describe("The day the expert's answer is due, as YYYY-MM-DD in TSI time: today or later. It ends at the end of that day. Null for the usual days from today; the card states the date either way.");

/** The moment a send would be due: the day given, else `kept` (a day picked while it waited), else the usual. */
export const sendDueAt = (due: string | null | undefined, usualDays: number, kept?: string | null): string => (due ? dueAtFor(due) : (kept ?? usualDueAt(usualDays)));

/** The confirm line's sentence for it: "Due by the end of Tue, Oct 27, Eastern time." */
export const dueSentence = (at: string): string => `Due by ${dueWords(at)}.`;
