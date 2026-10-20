import { CLEANUP_LISTS } from "./cleanup-lists";
import { filterRows, sortRows, SORTS, type LibraryRow, type LibrarySort } from "./facets";
import { inViewOrder } from "./reading";

/**
 * D-258 part 4. Where an entry opened from a cleanup list sits in it, so the entry page can step
 * to the previous or next one. Pure, so the page and the tests share it.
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
  grouped: boolean;
  /** 0-based; null when the entry is no longer on the list (a person settled its flag). */
  at: number | null;
  total: number;
  prev: ListStep | null;
  next: ListStep | null;
}

/**
 * The order is the one the person saw: the list's rows in the link's sort, under trust headings when
 * the reading list grouped them (`grouped`), as library-view.tsx arranges them. Once the entry's flag
 * is settled and it drops off, it is placed back among the rows where its sort puts it, so Next is
 * the row after it now, even when someone else settled an earlier one meanwhile. `at`, where it was
 * when the link was made, is the fallback when the entry is gone from the Library altogether.
 */
export function listPlace(
  rows: LibraryRow[],
  id: string,
  opts: { list: string | null; sort?: string | null; grouped?: boolean; at?: number | null },
  now: Date,
): ListPlace | null {
  const list = opts.list;
  if (!list || !CLEANUP_LISTS.some((l) => l.key === list)) return null;
  const sort = opts.sort && (SORTS as readonly string[]).includes(opts.sort) ? (opts.sort as LibrarySort) : null;
  const grouped = !!opts.grouped;
  const arrange = (rs: LibraryRow[]) => inViewOrder(sortRows(rs, sort ?? "used"), grouped);
  const listed = filterRows(rows, { list: [list] }, now);
  const order = arrange(listed);
  const step = (i: number): ListStep | null => (order[i] ? { id: order[i].id, title: order[i].title, at: i } : null);
  const place = (at: number | null, before: number): ListPlace => ({ list, sort, grouped, at, total: order.length, prev: step(before - 1), next: step(at === null ? before : before + 1) });
  const here = order.findIndex((r) => r.id === id);
  if (here >= 0) return place(here, here);
  const self = rows.find((r) => r.id === id);
  const was = self ? arrange([...listed, self]).findIndex((r) => r.id === id) : Math.max(0, Math.min(opts.at ?? 0, order.length));
  return place(null, was);
}
