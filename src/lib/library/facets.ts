/**
 * WO-UI-10. Pure filtering, facet counts and sorting over a lean list of library rows.
 * No database imports: the Library page filters on the client with these, and the CSV
 * route and the tests run the same functions on the server, so a filter means one thing.
 *
 * Composition: values within one facet are OR, facets are AND. Each facet's counts are
 * taken over the rows that match every other facet (and the queue), so picking "ARM"
 * doesn't zero the other LOB options.
 */

export const FACET_KEYS = ["shelf", "trust", "lob", "topic", "type", "origin"] as const;
export type FacetKey = (typeof FACET_KEYS)[number];

/** The value a row carries for a facet when it has no tags there ("No topic", "No LOB"). */
export const NONE = "none";

export interface LibraryRow {
  id: string;
  title: string;
  trust: string;
  lob: string[];
  topic: string[];
  used: number | null;
  lastUsed: string | null;
  lastReviewed: string | null;
  nextReview: string | null;
  owner: string | null;
  origin: string;
  type: string;
  length: number;
  /** lib/library/shelves.ts: answers, knowledge articles, or the shelf a SharePoint file landed on. */
  shelf: string;
  /** One line from the tagging pass (D-020), when it has run. */
  summary: string | null;
}

export const QUEUES = ["review", "expiring"] as const;
export type Queue = (typeof QUEUES)[number];

export type LibraryFilters = Partial<Record<FacetKey, string[]>> & { queue?: Queue | null };

export const SORTS = ["used", "recent", "title", "reviewed"] as const;
export type LibrarySort = (typeof SORTS)[number];
export const SORT_LABELS: Record<LibrarySort, string> = {
  used: "Most used",
  recent: "Recently used",
  title: "Title",
  reviewed: "Least recently reviewed",
};

const DAY = 86_400_000;
export const EXPIRING_DAYS = 30;

export function facetValues(row: LibraryRow, key: FacetKey): string[] {
  switch (key) {
    case "shelf":
      return [row.shelf];
    case "trust":
      return [row.trust];
    case "lob":
      return row.lob.length ? row.lob : [NONE];
    case "topic":
      return row.topic.length ? row.topic : [NONE];
    case "type":
      return [row.type];
    case "origin":
      return [row.origin];
  }
}

/** Due for review within 30 days of `now` (overdue counts too: it has expired). */
export function isExpiring(row: LibraryRow, now: Date): boolean {
  if (!row.nextReview) return false;
  const due = new Date(row.nextReview).getTime();
  return !Number.isNaN(due) && due <= now.getTime() + EXPIRING_DAYS * DAY;
}

export function inQueue(row: LibraryRow, queue: Queue | null | undefined, now: Date): boolean {
  if (!queue) return true;
  if (queue === "review") return row.trust === "review_needed";
  return isExpiring(row, now);
}

export function matchesFilters(row: LibraryRow, filters: LibraryFilters, now: Date, except?: FacetKey): boolean {
  if (!inQueue(row, filters.queue, now)) return false;
  for (const key of FACET_KEYS) {
    if (key === except) continue;
    const wanted = filters[key];
    if (!wanted?.length) continue;
    const have = facetValues(row, key);
    if (!have.some((v) => wanted.includes(v))) return false;
  }
  return true;
}

export function filterRows(rows: LibraryRow[], filters: LibraryFilters, now: Date): LibraryRow[] {
  return rows.filter((r) => matchesFilters(r, filters, now));
}

export interface FacetOption {
  value: string;
  count: number;
}

/** Options per facet, most common first. A selected value stays listed at zero so it can be cleared. */
export function facetCounts(rows: LibraryRow[], filters: LibraryFilters, now: Date): Record<FacetKey, FacetOption[]> {
  const out = {} as Record<FacetKey, FacetOption[]>;
  for (const key of FACET_KEYS) {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (!matchesFilters(row, filters, now, key)) continue;
      for (const v of facetValues(row, key)) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    for (const v of filters[key] ?? []) if (!counts.has(v)) counts.set(v, 0);
    out[key] = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || (a.value === NONE ? 1 : b.value === NONE ? -1 : a.value.localeCompare(b.value)));
  }
  return out;
}

const time = (iso: string | null) => (iso ? new Date(iso).getTime() || 0 : 0);

export function sortRows(rows: LibraryRow[], sort: LibrarySort): LibraryRow[] {
  const copy = [...rows];
  switch (sort) {
    case "used":
      return copy.sort((a, b) => (b.used ?? -1) - (a.used ?? -1) || a.title.localeCompare(b.title));
    case "recent":
      return copy.sort((a, b) => time(b.lastUsed) - time(a.lastUsed) || (b.used ?? -1) - (a.used ?? -1));
    case "title":
      return copy.sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }));
    case "reviewed":
      // Never reviewed first, then the oldest review.
      return copy.sort((a, b) => time(a.lastReviewed) - time(b.lastReviewed) || (b.used ?? -1) - (a.used ?? -1));
  }
}

type ParamSource = URLSearchParams | Record<string, string | string[] | undefined>;

function read(params: ParamSource, key: string): string | null {
  if (params instanceof URLSearchParams) return params.get(key);
  const v = params[key];
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

/** `?trust=a,b&lob=ARM&queue=review&sort=title&q=...` as the page writes it (nuqs arrays are comma-separated). */
export function parseLibraryParams(params: ParamSource): { filters: LibraryFilters; sort: LibrarySort | null; q: string } {
  const filters: LibraryFilters = {};
  for (const key of FACET_KEYS) {
    const raw = read(params, key);
    const values = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
    if (values.length) filters[key] = values;
  }
  const queue = read(params, "queue");
  if (queue && (QUEUES as readonly string[]).includes(queue)) filters.queue = queue as Queue;
  const sortRaw = read(params, "sort");
  const sort = sortRaw && (SORTS as readonly string[]).includes(sortRaw) ? (sortRaw as LibrarySort) : null;
  return { filters, sort, q: (read(params, "q") ?? "").trim() };
}

export function hasFilters(filters: LibraryFilters): boolean {
  return !!filters.queue || FACET_KEYS.some((k) => (filters[k]?.length ?? 0) > 0);
}
