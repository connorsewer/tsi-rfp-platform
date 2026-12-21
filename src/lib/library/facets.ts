/**
 * WO-UI-10. Pure filtering, facet counts and sorting over a lean list of library rows.
 * No database imports: the Library page filters on the client with these, and the CSV
 * route and the tests run the same functions on the server, so a filter means one thing.
 *
 * Composition: values within one facet are OR, facets are AND. Each facet's counts are
 * taken over the rows that match every other facet (and the queue), so picking "ARM"
 * doesn't zero the other LOB options.
 */

import type { SentBefore } from "./sent-before";
import { RETIRED_TRUST } from "./cleanup";
import { listsTakeFolded } from "./cleanup-lists";
import { DAY_MS } from "@/lib/time/day";

export const FACET_KEYS = ["list", "shelf", "trust", "sent", "cleanup", "lob", "topic", "owner", "type", "origin", "bid", "added"] as const;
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
  /** The Expert (D-554), stored as `owner_id`. */
  owner: string | null;
  /** D-554. The Writer, who keeps the entry current. */
  writer?: string | null;
  origin: string;
  type: string;
  length: number;
  /** lib/library/shelves.ts: answers, knowledge articles, or the shelf a SharePoint file landed on. */
  shelf: string;
  /** One line from the tagging pass (D-020), when it has run. */
  summary: string | null;
  /** D-258: the answer's first words on one line, for the reading list (reading.ts openingOf). */
  opening?: string | null;
  /** D-049: what the refine and tagging passes found (cleanup.ts). */
  cleanup: string[];
  /** On Responsive's used-three-times list (D-039). */
  heavy: boolean;
  /** The one cleanup list the entry is on, from its open flags (cleanup-lists.ts); load.ts sets it. */
  list?: string | null;
  /** D-258 part 3: what the pass found for the flag that put it on that list, in one line (cleanup-reason.ts). */
  reason?: string | null;
  /** D-378 PR 2: Sent before (sent-before.ts), with how many bids and the latest; load.ts sets it. */
  sent?: SentBefore | null;
  /** D-616: the bids it went out in, as the Bid filter's values (bid-facet.ts); load.ts sets it, and leaves it off when there are none. */
  bids?: string[];
  /** D-643: the bid it came into the Library from (added-from.ts); load.ts sets it, and leaves it off when there is none. */
  addedFrom?: string;
}

/**
 * D-378 PR 2: the value of the `sent` filter for a Sent before entry. It is evidence, not a trust status, so it has a
 * filter of its own and the Trust filter still reads the entry's trust status (an entry Sent before is still Unreviewed there).
 */
export const SENT_BEFORE = "sent_before";

export const QUEUES = ["review", "unreviewed", "expiring"] as const;
export type Queue = (typeof QUEUES)[number];

/** `all` shows retired entries and folded copies, which the list leaves out by default (D-049). */
export type LibraryFilters = Partial<Record<FacetKey, string[]>> & { queue?: Queue | null; all?: boolean };

export const SORTS = ["priority", "used", "recent", "title", "reviewed"] as const;
export type LibrarySort = (typeof SORTS)[number];
export const SORT_LABELS: Record<LibrarySort, string> = {
  priority: "Review order",
  used: "Most used",
  recent: "Recently used",
  title: "Title",
  reviewed: "Least recently reviewed",
};

/** A Library entry whose next review falls within this many days is in the review-due queue. */
export const REVIEW_DUE_DAYS = 30;

function facetValues(row: LibraryRow, key: FacetKey): string[] {
  switch (key) {
    case "list":
      // An entry on no list has no value here.
      return row.list ? [row.list] : [];
    case "shelf":
      return [row.shelf];
    case "trust":
      return [row.trust];
    case "sent":
      // Only Sent before entries carry a value, so the filter has one choice.
      return row.sent ? [SENT_BEFORE] : [];
    case "cleanup":
      return row.cleanup;
    case "lob":
      return row.lob.length ? row.lob : [NONE];
    case "topic":
      return row.topic.length ? row.topic : [NONE];
    case "owner":
      // The entry owner's person id, or "No owner".
      return [row.owner ?? NONE];
    case "type":
      return [row.type];
    case "origin":
      return [row.origin];
    case "bid":
      return row.bids ?? [];
    case "added":
      return row.addedFrom ? [row.addedFrom] : [];
  }
}

/** Due for review within REVIEW_DUE_DAYS of `now` (overdue counts too: it has expired). */
function isExpiring(row: LibraryRow, now: Date): boolean {
  if (!row.nextReview) return false;
  const due = new Date(row.nextReview).getTime();
  return !Number.isNaN(due) && due <= now.getTime() + REVIEW_DUE_DAYS * DAY_MS;
}

/**
 * D-049. The first review: unreviewed answers that are worth a person's time,
 * so not a copy folded into another entry and not an empty or see-attached stub.
 */
export function awaitsFirstReview(row: Pick<LibraryRow, "trust" | "cleanup" | "shelf">): boolean {
  return row.trust === "imported_unreviewed" && row.shelf === "answers" && !row.cleanup.includes("folded") && !row.cleanup.includes("no_answer");
}

export function inQueue(row: LibraryRow, queue: Queue | null | undefined, now: Date): boolean {
  if (!queue) return true;
  if (queue === "review") return row.trust === "review_needed";
  if (queue === "unreviewed") return awaitsFirstReview(row);
  return isExpiring(row, now);
}

const RETIRED = new Set<string>(RETIRED_TRUST);

/** Out of circulation: retired, or a copy folded into another entry. */
export function isRetired(row: Pick<LibraryRow, "trust" | "cleanup">): boolean {
  return RETIRED.has(row.trust) || row.cleanup.includes("folded");
}

/**
 * Retired rows show when asked for: `all`, or a filter that names what retired them. While
 * counting a facet, that facet's own values count as asked for, so "Archived" stays findable.
 */
function shown(row: LibraryRow, filters: LibraryFilters, except?: FacetKey): boolean {
  if (filters.all || !isRetired(row)) return true;
  const trustOk = !RETIRED.has(row.trust) || except === "trust" || !!filters.trust?.includes(row.trust);
  // A cleanup list that works folded copies asks for them too, and counts them only then, so a count matches its list.
  const foldOk = !row.cleanup.includes("folded") || except === "cleanup" || (except === "list" && listsTakeFolded(row.list ? [row.list] : [])) || !!filters.cleanup?.includes("folded") || listsTakeFolded(filters.list);
  return trustOk && foldOk;
}

function matchesFilters(row: LibraryRow, filters: LibraryFilters, now: Date, except?: FacetKey): boolean {
  if (!shown(row, filters, except)) return false;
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
    case "priority":
      // The review order: the used-three-times list, then use, then recent use.
      return copy.sort((a, b) => Number(b.heavy) - Number(a.heavy) || (b.used ?? -1) - (a.used ?? -1) || time(b.lastUsed) - time(a.lastUsed) || a.title.localeCompare(b.title));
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
  if (read(params, "all") === "1") filters.all = true;
  return { filters, sort, q: (read(params, "q") ?? "").trim() };
}

export function hasFilters(filters: LibraryFilters): boolean {
  return !!filters.queue || FACET_KEYS.some((k) => (filters[k]?.length ?? 0) > 0);
}

/** The sort a list opens on: review order in the first-review queue, else most used. */
export const defaultSort = (queue: Queue | null | undefined): LibrarySort => (queue === "unreviewed" ? "priority" : "used");
