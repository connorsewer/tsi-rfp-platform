import type { Db } from "@/lib/domain/db";
import { awaitsFirstReview, sortRows, type LibraryRow } from "./facets";
import { loadLibraryRows } from "./load";
import { shippedEvidence, type ShippedEvidence } from "./shipped";

/**
 * D-049 (audit L-01, L-02). The library's review queue: entries sent back to review or marked
 * stale come first, then the first review of every usable answer nobody has reviewed yet,
 * each group in review order (the used-three-times list, then use, then recent use).
 *
 * D-155 (KB plan step 5). "Sent in bids" is the batch worth confirming first: entries still
 * waiting on a person that went out in shipped proposals (D-152), most bids first, then wins,
 * then the latest. `owner` narrows any view to one owner's entries, so an owner gets their batch.
 */

export const REVIEW_VIEWS = ["all", "returned", "first", "sent"] as const;
export type ReviewView = (typeof REVIEW_VIEWS)[number];
/** LI-05: "returned" counts stale entries too, so it isn't called "In review" (the Library's In review is sent back only). */
export const REVIEW_VIEW_LABELS: Record<ReviewView, string> = { all: "All", returned: "Sent back or stale", first: "Unreviewed", sent: "Sent in bids" };

const returned = (r: LibraryRow) => r.trust === "review_needed" || r.trust === "stale";

export interface ReviewQueue {
  view: ReviewView;
  rows: LibraryRow[];
  counts: Record<ReviewView, number>;
  /** Shipped evidence for the entries that have any. */
  evidence: Map<string, ShippedEvidence>;
}

export interface ReviewQueueOptions {
  owner?: string | null;
  evidence?: Map<string, ShippedEvidence>;
}

/** Most bids first, then most won, then the latest shipped. */
export function byEvidence(rows: LibraryRow[], evidence: Map<string, ShippedEvidence>): LibraryRow[] {
  return rows
    .filter((r) => evidence.has(r.id))
    .sort((a, b) => {
      const x = evidence.get(a.id)!;
      const y = evidence.get(b.id)!;
      return y.bids - x.bids || y.won - x.won || (y.last_shipped ?? "").localeCompare(x.last_shipped ?? "");
    });
}

export function reviewQueue(db: Db, view: ReviewView = "all", rows: LibraryRow[] = loadLibraryRows(db), opts: ReviewQueueOptions = {}): ReviewQueue {
  const evidence = opts.evidence ?? shippedEvidence(db);
  const scoped = opts.owner ? rows.filter((r) => r.owner === opts.owner) : rows;
  const back = sortRows(scoped.filter(returned), "priority");
  const first = sortRows(scoped.filter(awaitsFirstReview), "priority");
  const sent = byEvidence([...back, ...first], evidence);
  const counts = { all: back.length + first.length, returned: back.length, first: first.length, sent: sent.length };
  const pick = { all: [...back, ...first], returned: back, first, sent };
  return { view, counts, evidence, rows: pick[view] };
}

export const isReviewView = (v: unknown): v is ReviewView => typeof v === "string" && (REVIEW_VIEWS as readonly string[]).includes(v);
