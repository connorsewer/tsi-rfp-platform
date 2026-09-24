import type { Db } from "@/lib/domain/db";
import { awaitsFirstReview, sortRows, type LibraryRow } from "./facets";
import { loadLibraryRows } from "./load";

/**
 * D-049 (audit L-01, L-02). The library's review queue: entries sent back to review or marked
 * stale come first, then the first review of every usable answer nobody has reviewed yet,
 * each group in review order (the used-three-times list, then use, then recent use).
 */

export const REVIEW_VIEWS = ["all", "returned", "first"] as const;
export type ReviewView = (typeof REVIEW_VIEWS)[number];
/** LI-05: "returned" counts stale entries too, so it isn't called "In review" (the Library's In review is sent back only). */
export const REVIEW_VIEW_LABELS: Record<ReviewView, string> = { all: "All", returned: "Sent back or stale", first: "Unreviewed" };

const returned = (r: LibraryRow) => r.trust === "review_needed" || r.trust === "stale";

export interface ReviewQueue {
  view: ReviewView;
  rows: LibraryRow[];
  counts: Record<ReviewView, number>;
}

export function reviewQueue(db: Db, view: ReviewView = "all", rows: LibraryRow[] = loadLibraryRows(db)): ReviewQueue {
  const back = sortRows(rows.filter(returned), "priority");
  const first = sortRows(rows.filter(awaitsFirstReview), "priority");
  const counts = { all: back.length + first.length, returned: back.length, first: first.length };
  return { view, counts, rows: view === "returned" ? back : view === "first" ? first : [...back, ...first] };
}

export const isReviewView = (v: unknown): v is ReviewView => typeof v === "string" && (REVIEW_VIEWS as readonly string[]).includes(v);
