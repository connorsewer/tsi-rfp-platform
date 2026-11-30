import type { Db } from "@/lib/domain/db";
import { isRetired } from "@/lib/domain/trust-sets";
import { awaitsFirstReview, NONE, sortRows, type LibraryRow } from "./facets";
import { loadLibraryRows } from "./load";
import { sentBefore, type SentBefore } from "./sent-before";
import { shippedEvidence, type ShippedEvidence } from "./shipped";

/**
 * D-049. The library's review queue: entries sent back to review or marked
 * stale come first, then the first review of every usable answer nobody has reviewed yet,
 * each group in review order (the used-three-times list, then use, then recent use).
 *
 * D-155 (KB plan step 5), D-378 PR 2. "Sent before" is the batch worth confirming first: unreviewed entries
 * TSI sent word for word in 2 or more bids in the last year with no check holding them (sent-before.ts),
 * most bids first, then wins, then the latest. `owner` narrows any view to one owner's entries, so an owner
 * gets their batch.
 *
 * B6. "Most used" is the top-100 review Today asks for: of the 100 most-used entries still in
 * use, the ones waiting on a person, most used first, so a writer's day starts where drafts cite most.
 */

export const REVIEW_VIEWS = ["all", "used", "returned", "first", "sent"] as const;
export type ReviewView = (typeof REVIEW_VIEWS)[number];
/** "returned" counts stale entries too, so it isn't called "In review" (the Library's In review is sent back only). */
export const REVIEW_VIEW_LABELS: Record<ReviewView, string> = { all: "All", used: "Most used", returned: "Sent back or stale", first: "Unreviewed", sent: "Sent before" };

const returned = (r: LibraryRow) => r.trust === "review_needed" || r.trust === "stale";

export interface ReviewQueue {
  view: ReviewView;
  rows: LibraryRow[];
  counts: Record<ReviewView, number>;
  evidence: Map<string, ShippedEvidence>;
  /** D-378: the Sent before entries and their bids. */
  proven: ReadonlyMap<string, SentBefore>;
  /** How many entries the most-used pool holds: 100, or every entry in use when there are fewer. */
  top: number;
}

export interface ReviewQueueOptions {
  owner?: string | null;
  evidence?: Map<string, ShippedEvidence>;
  proven?: ReadonlyMap<string, SentBefore>;
}

/** Sent before entries, most bids first, then most won, then the latest sent. */
function byProof(rows: LibraryRow[], proven: ReadonlyMap<string, SentBefore>, evidence: Map<string, ShippedEvidence>): LibraryRow[] {
  return rows
    .filter((r) => proven.has(r.id))
    .sort((a, b) => {
      const x = proven.get(a.id)!;
      const y = proven.get(b.id)!;
      return y.bids - x.bids || (evidence.get(b.id)?.won ?? 0) - (evidence.get(a.id)?.won ?? 0) || y.last.localeCompare(x.last);
    });
}

/** How many of the most-used entries the top-100 review covers. */
export const TOP_USED = 100;

/** The most-used entries still in use (not retired, not folded into another), most used first: the pool Today's top-100 review counts too (review-progress.ts). */
export function topUsedRows(rows: LibraryRow[]): LibraryRow[] {
  const live = rows.filter((r) => !isRetired(r.trust) && !r.cleanup.includes("folded"));
  return sortRows(live, "used").slice(0, TOP_USED);
}

const topUsed = (rows: LibraryRow[]) => new Set(topUsedRows(rows).map((r) => r.id));

export function reviewQueue(db: Db, view: ReviewView = "all", rows: LibraryRow[] = loadLibraryRows(db), opts: ReviewQueueOptions = {}): ReviewQueue {
  const evidence = opts.evidence ?? shippedEvidence(db);
  // The rows carry Sent before when load.ts read them; rows from elsewhere are read here.
  const proven = opts.proven ?? (rows.some((r) => r.sent !== undefined) ? new Map(rows.filter((r) => r.sent).map((r) => [r.id, r.sent!] as const)) : sentBefore(db));
  // `owner` "none" is the entries nobody owns.
  const scoped = opts.owner ? rows.filter((r) => (opts.owner === NONE ? !r.owner : r.owner === opts.owner)) : rows;
  const back = sortRows(scoped.filter(returned), "priority");
  const first = sortRows(scoped.filter(awaitsFirstReview), "priority");
  const sent = byProof(first, proven, evidence);
  const top = topUsed(rows);
  const used = sortRows([...back, ...first].filter((r) => top.has(r.id)), "used");
  const counts = { all: back.length + first.length, used: used.length, returned: back.length, first: first.length, sent: sent.length };
  const pick = { all: [...back, ...first], used, returned: back, first, sent };
  return { view, counts, evidence, proven, top: top.size, rows: pick[view] };
}

export const isReviewView = (v: unknown): v is ReviewView => typeof v === "string" && (REVIEW_VIEWS as readonly string[]).includes(v);

/** The queue's view and owner from the address (`?v=`, `?owner=`), read one way for the page and its download. */
export function reviewScope(query: { v?: unknown; owner?: unknown }): { view: ReviewView; owner: string | null } {
  return { view: isReviewView(query.v) ? query.v : "all", owner: typeof query.owner === "string" && query.owner ? query.owner : null };
}
