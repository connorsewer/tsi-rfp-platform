import { TSI_ZONE, dayInZone, teamZone } from "./zone";

/**
 * Today as YYYY-MM-DD, on the clock a stored day was written on. A day taken from
 * `toISOString()` is the day in UTC, which turns over at 7 PM Eastern, so every "today"
 * comes from one of these two (`days.test.ts` holds the tree to that).
 */

/**
 * Today on TSI's Eastern clock (D-164): for days a person picks or the app stores without a time,
 * such as a document's valid-through day, a fact's as-of day, a recheck day, due days and What is new.
 */
export const tsiDay = (now: Date = new Date()): string => dayInZone(now, TSI_ZONE);

/** Today on the team's clock (D-164): for days read where the team works, such as away days and the day on a file a person downloads. */
export const teamDay = (now: Date = new Date()): string => dayInZone(now, teamZone());

/** The Eastern day a stored value falls on: a bare day as it is, an instant on TSI's clock. */
export const tsiDayOf = (stored: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(stored) ? stored : tsiDay(new Date(stored)));
