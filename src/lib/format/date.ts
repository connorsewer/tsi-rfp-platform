import { TSI_ZONE } from "@/lib/time/zone";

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
