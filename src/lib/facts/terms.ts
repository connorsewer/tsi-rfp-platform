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

/** "Every 6 months" from 180; "Never" for a fact not checked again by date (D-576). */
export const everyWords = (days: number | null) =>
  days === null ? "Never" : days % 365 === 0 ? (days === 365 ? "Every year" : `Every ${days / 365} years`) : days % 30 === 0 ? (days === 30 ? "Every month" : `Every ${days / 30} months`) : `Every ${days} days`;

/** D-576. A fact's cycle as a picker or URL value: its days, or "never". */
export const NEVER_VALUE = "never";
export const cycleValue = (days: number | null) => (days === null ? NEVER_VALUE : String(days));
/** The days a picker or URL value stores: null for Never, undefined for anything else it cannot read. */
export function cycleDays(v: string): number | null | undefined {
  if (v === NEVER_VALUE) return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}
/** A cycle filter value in words: "Every year", "Never". */
export const cycleLabel = (v: string) => everyWords(cycleDays(v) ?? null);
/** The cycles a fact's picker offers: the one list, the fact's own value when it is off the list, then Never last. */
export function cycleChoices(current: number | null): Array<{ value: string; label: string }> {
  const days = [...new Set<number>([...REVIEW_CHOICES, ...(current === null ? [] : [current])])].sort((a, b) => a - b);
  return [...days, null].map((d) => ({ value: cycleValue(d), label: everyWords(d) }));
}
