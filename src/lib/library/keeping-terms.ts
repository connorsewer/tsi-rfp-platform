import { DAY_MS } from "@/lib/time/day";
import { tsiDay, tsiDayOf } from "@/lib/time/days";

/**
 * D-554. The words and sums every Library item is kept by: the one cycle list, the one due-date sum
 * and the one status. Pure and client-safe, so the Writers page, the Library and Facts filters, the
 * CSV, Ask and the tests read the same rules. `keeping.ts` reads the stores; this holds the rules.
 */

/** The cycles every item offers, in months: a month, 3 months, 6 months, a year, 2 years (Connor, 11-18). */
export const CHECK_EVERY = [1, 3, 6, 12, 24] as const;
export type CheckEvery = (typeof CHECK_EVERY)[number];

/** A fact stores its cycle in days (D-101); these are the days each choice stores, today's stored choices kept. */
export const FACT_DAYS: Record<CheckEvery, number> = { 1: 30, 3: 90, 6: 180, 12: 365, 24: 730 };

/** An entry stores months (`review_cadence`), a fact stores days (`review_every_days`). */
export type Cycle = { months: number } | { days: number };

/** The list choice a stored cycle is, or null for a stored value off the list (a fact checked every 45 days). */
export function choiceOf(cycle: Cycle): CheckEvery | null {
  if ("months" in cycle) return (CHECK_EVERY as readonly number[]).includes(cycle.months) ? (cycle.months as CheckEvery) : null;
  return CHECK_EVERY.find((m) => FACT_DAYS[m] === cycle.days) ?? null;
}

/** "Every month", "Every 3 months", "Every year", "Every 2 years"; a value off the list in its own unit, "Every 45 days". */
export function cycleWords(cycle: Cycle): string {
  const m = choiceOf(cycle) ?? ("months" in cycle ? cycle.months : null);
  if (m === null) return `Every ${(cycle as { days: number }).days} days`;
  if (m === 1) return "Every month";
  if (m === 12) return "Every year";
  if (m % 12 === 0) return `Every ${m / 12} years`;
  return `Every ${m} months`;
}

/** A date-only day ("2026-06-30") or an ISO time, as epoch ms. A day is read at noon UTC, so it is the same day in every US zone (D-534). */
export function instant(s: string | null | undefined): number | null {
  const t = s ? Date.parse(s.length === 10 ? `${s}T12:00:00Z` : s) : NaN;
  return Number.isFinite(t) ? t : null;
}

/**
 * The one due-date sum (D-554): the last check plus the cycle, as an ISO time, or null when nothing was
 * ever checked. Months move the calendar month, as `Date` does; days add whole days.
 */
export function dueAt(checkedAt: string | null | undefined, cycle: Cycle): string | null {
  const t = instant(checkedAt);
  if (t === null) return null;
  if ("days" in cycle) return new Date(t + cycle.days * DAY_MS).toISOString();
  const d = new Date(t);
  d.setUTCMonth(d.getUTCMonth() + cycle.months);
  return d.toISOString();
}

/** Where an item stands. "No writer" is a filter value beside these, never a status. */
export const KEEP_STATUSES = ["overdue", "due_soon", "current", "not_checked"] as const;
export type KeepStatus = (typeof KEEP_STATUSES)[number];
export const STATUS_WORDS: Record<KeepStatus, string> = { overdue: "Overdue", due_soon: "Due soon", current: "Current", not_checked: "Not checked yet" };
export const isKeepStatus = (v: unknown): v is KeepStatus => typeof v === "string" && (KEEP_STATUSES as readonly string[]).includes(v);

/**
 * The one status (D-554). Never checked: Not checked yet. An early signal (a rework mark, an out-of-date
 * read) or a due day before today: Overdue. A due day within the window (policy
 * `library.review_due_window_days`): Due soon. Otherwise Current. Days are read on TSI's clock, as
 * Today's rechecks are. A record only: nothing a status says stops a bid (D-545).
 */
export function statusOf(item: { checkedAt: string | null; dueAt: string | null; early?: boolean }, now: Date, windowDays: number): KeepStatus {
  if (item.early) return "overdue";
  if (!item.dueAt) return item.checkedAt ? "current" : "not_checked";
  const due = tsiDayOf(item.dueAt);
  const today = tsiDay(now);
  if (due < today) return "overdue";
  return due <= tsiDay(new Date(now.getTime() + windowDays * DAY_MS)) ? "due_soon" : "current";
}

/** The filter value for an item nobody writes or nobody is the expert on. */
export const NOBODY = "none";
