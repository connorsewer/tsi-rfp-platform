/**
 * D-378 PR 2. The words for Sent before, shared by the label, the review queue and the confirm sheet.
 * Client-safe: no database reads. Dates are bid days (YYYY-MM-DD), so they are read as days, never shifted by a zone.
 */

export interface SentBeforeMark {
  bids: number;
  /** The latest bid's day (YYYY-MM-DD). */
  last: string;
}

/** "Oct 2, 2026" for a bid day; `year: false` leaves the year off. */
export function bidDay(day: string, year = true): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
}

/** The label's tip: what Sent before means for this entry. */
export function sentBeforeTip(m: SentBeforeMark): string {
  return `TSI sent these words in ${m.bids} bids in the last 12 months, the latest on ${bidDay(m.last)}. Nobody has reviewed it yet.`;
}
