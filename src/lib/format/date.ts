import { dayInZone, teamZone } from "@/lib/time/zone";
import { shownZone } from "@/lib/time/request-zone";

/**
 * Moments for display (D-052). Every helper reads the instant in one named zone, so
 * the server and any browser print the same day: the one passed (the person's own, from
 * `viewerZone` or `useZone`), else the team's (D-164). Deadlines have their own zone and live in
 * `src/components/rfp/dates.ts`; these are for events, sends and runs.
 *
 * Each takes an ISO instant (anything `new Date` reads). An unreadable one prints "Invalid Date",
 * the same as the inline calls these replace.
 */

/** "Sep 24". */
export const monthDay = (iso: string, zone: string = shownZone()): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone });

/** "Thu, Sep 24". */
export const weekdayMonthDay = (iso: string, zone: string = shownZone()): string =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: zone });

/** "Sep 24, 2026". */
export const monthDayYear = (iso: string, zone: string = shownZone()): string =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: zone });

/** "Sep 24, 2:05 PM". */
export const monthDayTime = (iso: string, zone: string = shownZone()): string =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone });

/** "Sep 24, 2026, 2:05:09 PM CDT": the whole moment, for the tooltip behind a short one. */
export const fullMoment = (iso: string, zone: string = shownZone()): string => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "long", timeZone: zone });

/** "2:05 PM". */
export const timeOfDay = (iso: string, zone: string = shownZone()): string => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone });

const BARE_DAY = /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?Z)?$/;

/**
 * "Sep 24" for a planned day. A plan or SLA date the model wrote as a bare day
 * ("2026-11-10", or midnight UTC) reads as that day; a real instant reads on TSI's clock.
 */
export const plannedDay = (iso: string, zone: string = shownZone()): string =>
  BARE_DAY.test(iso)
    ? new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
    : monthDay(iso, zone);

/**
 * Whether a planned date has passed. A bare day is due through the whole of that day on the team's
 * clock, so it turns overdue the next morning, not at 7 pm the evening before (midnight UTC); a real
 * instant passes at that instant.
 */
export function plannedOverdue(iso: string, now: Date, zone: string = teamZone()): boolean {
  if (BARE_DAY.test(iso)) return iso.slice(0, 10) < dayInZone(now, zone);
  const at = Date.parse(iso);
  return !Number.isNaN(at) && at < now.getTime();
}

/** D-332: how many days late a planned date is, on the team's clock (0 is "Late today"), or null while it hasn't passed. */
export function plannedLateDays(iso: string, now: Date, zone: string = teamZone()): number | null {
  if (!plannedOverdue(iso, now, zone)) return null;
  const day = BARE_DAY.test(iso) ? iso.slice(0, 10) : dayInZone(new Date(iso), zone);
  return Math.max(0, Math.round((Date.parse(dayInZone(now, zone)) - Date.parse(day)) / 86_400_000));
}

/**
 * The same day `plannedDay` prints, as a date input's value ("2026-11-10"), so a picker opens on
 * the day the row shows. Empty for an unreadable value.
 */
export function plannedDate(iso: string, zone: string = shownZone()): string {
  if (BARE_DAY.test(iso)) return iso.slice(0, 10);
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : dayInZone(at, zone);
}
