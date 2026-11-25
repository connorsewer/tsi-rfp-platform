/**
 * D-101. The registry's stewardship terms, client-safe: the page and the drawer read them too.
 */

/** The source an in-app fact carries, so the import and the page can tell it from a KB row. */
export const APP_SOURCE = "app";
export const DEFAULT_REVIEW_DAYS = 365;
/** D-534, D-554: the cycles the Facts table offers, the same list every Library item offers. Monthly is for a figure that moves often. */
export const REVIEW_CHOICES = [30, 90, 180, 365, 730] as const;
/** The shortest and longest wait between checks a person may set. */
export const REVIEW_DAYS_MIN = 7;
export const REVIEW_DAYS_MAX = 730;
export const REVIEW_RANGE_WORDS = `Check it every ${REVIEW_DAYS_MIN} to ${REVIEW_DAYS_MAX} days.`;

/** "Every 6 months" from 180. */
export const everyWords = (days: number) =>
  days % 365 === 0 ? (days === 365 ? "Every year" : `Every ${days / 365} years`) : days % 30 === 0 ? (days === 30 ? "Every month" : `Every ${days / 30} months`) : `Every ${days} days`;
