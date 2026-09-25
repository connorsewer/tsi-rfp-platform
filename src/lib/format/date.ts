import { TSI_ZONE, dayInZone } from "@/lib/time/zone";

/**
 * Moments on TSI's clock for display (audit CS-10, D-052). Every helper reads the instant in
 * `TSI_ZONE`, so the server and any browser print the same day. Deadlines have their own zone and
 * live in `src/components/rfp/dates.ts`; these are for events, sends and runs.
 *
 * Each takes an ISO instant (anything `new Date` reads). An unreadable one prints "Invalid Date",
 * the same as the inline calls these replace.
 */

/** "Sep 24". */
export const monthDay = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TSI_ZONE });

/** "Thu, Sep 24". */
export const weekdayMonthDay = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: TSI_ZONE });

/** "Sep 24, 2026". */
export const monthDayYear = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: TSI_ZONE });

/** "Sep 24, 2:05 PM". */
export const monthDayTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TSI_ZONE });

/** "2:05 PM". */
export const timeOfDay = (iso: string): string => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TSI_ZONE });

const BARE_DAY = /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?Z)?$/;

/**
 * "Sep 24" for a planned day (audit CS-10). A plan or SLA date the model wrote as a bare day
 * ("2026-11-10", or midnight UTC) reads as that day; a real instant reads on TSI's clock.
 */
export const plannedDay = (iso: string): string =>
  BARE_DAY.test(iso)
    ? new Date(iso.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
    : monthDay(iso);

/**
 * The same day `plannedDay` prints, as a date input's value ("2026-11-10"), so a picker opens on
 * the day the row shows (AE-2). Empty for an unreadable value.
 */
export function plannedDate(iso: string): string {
  if (BARE_DAY.test(iso)) return iso.slice(0, 10);
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : dayInZone(at, TSI_ZONE);
}
