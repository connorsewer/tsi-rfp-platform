import { CLEANUP_LISTS } from "./cleanup-lists";
import { filterRows, sortRows, SORTS, type LibraryRow, type LibrarySort } from "./facets";
import { groupByTrust, groupsUnder } from "./reading";

/**
 * D-258 part 4. Where an entry opened from a cleanup list sits in it, so the entry page can step
 * to the previous or next one. The order is the Library's for the same list and sort (a trust-grouped
 * sort runs in group order, as the reading list does). Pure, so the page and the tests share it.
 */

export interface ListStep {
  id: string;
  title: string;
  /** Its place in the list, for its own link onward. */
  at: number;
}

export interface ListPlace {
  list: string;
  sort: LibrarySort | null;
  /** 0-based; null when the entry is no longer on the list (a person settled its flag). */
  at: number | null;
  total: number;
  prev: ListStep | null;
  next: ListStep | null;
}

/**
 * `at` is where the entry was when the link was made: once its flag is settled and it drops off,
 * the entry that took that place is next, so a list is worked down without going back to it.
 */
export function listPlace(rows: LibraryRow[], id: string, opts: { list: string | null; sort?: string | null; at?: number | null }, now: Date): ListPlace | null {
  if (!opts.list || !CLEANUP_LISTS.some((l) => l.key === opts.list)) return null;
  const sort = opts.sort && (SORTS as readonly string[]).includes(opts.sort) ? (opts.sort as LibrarySort) : null;
  const sorted = sortRows(filterRows(rows, { list: [opts.list] }, now), sort ?? "used");
  const order = groupsUnder(sort ?? "used", false) ? groupByTrust(sorted).flatMap((g) => g.rows) : sorted;
  const step = (i: number): ListStep | null => (order[i] ? { id: order[i].id, title: order[i].title, at: i } : null);
  const here = order.findIndex((r) => r.id === id);
  if (here >= 0) return { list: opts.list, sort, at: here, total: order.length, prev: step(here - 1), next: step(here + 1) };
  const was = Math.max(0, Math.min(opts.at ?? 0, order.length));
  return { list: opts.list, sort, at: null, total: order.length, prev: step(was - 1), next: step(was) };
}
