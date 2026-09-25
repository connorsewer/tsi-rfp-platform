/**
 * D-100. The registry's stewardship terms, client-safe: the page and the drawer read them too.
 */

/** The source an in-app fact carries, so the import and the page can tell it from a KB row. */
export const APP_SOURCE = "app";
export const DEFAULT_REVIEW_DAYS = 365;
/** How often an owner may be asked to confirm a fact. */
export const REVIEW_CHOICES = [90, 180, 365] as const;

/** "Every 6 months" from 180. */
export const everyWords = (days: number) => (days % 365 === 0 ? (days === 365 ? "Every year" : `Every ${days / 365} years`) : days % 30 === 0 ? `Every ${days / 30} months` : `Every ${days} days`);
