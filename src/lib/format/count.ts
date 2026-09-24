/**
 * Counts in copy (audit CS-10): one home for "3 answers", so every screen pluralizes the same way.
 * Pure string work, safe in client components.
 */

/** The word for a count: `one` for exactly 1, `many` (default `one` + "s") for anything else, 0 included. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}

/** "3 answers", "1 answer", "0 answers". The number as written, no grouping. */
export function count(n: number, one: string, many?: string): string {
  return `${n} ${plural(n, one, many)}`;
}

/** 12450 reads "12,450". Always en-US, so the server and every browser agree. */
export function groupedNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/** "12,450 items": `count` with the number grouped en-US. */
export function countGrouped(n: number, one: string, many?: string): string {
  return `${groupedNumber(n)} ${plural(n, one, many)}`;
}

/**
 * `count` with the number grouped in the runtime's own locale (`n.toLocaleString()` with no locale).
 * Kept for the few lines that have always read that way; prefer `countGrouped` in new code.
 */
export function countLocale(n: number, one: string, many?: string): string {
  return `${n.toLocaleString()} ${plural(n, one, many)}`;
}
