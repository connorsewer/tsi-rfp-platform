import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { beforeApprove } from "./before-approve";
import { loadContentDetail, mustAlsoReview } from "./detail";
import { isReviewView, reviewQueue } from "./review-queue";

/** Rows the queue column lists around the open card; the rest are counted. */
export const REVIEW_WINDOW = 60;

/**
 * What Library › To review shows (WO-ask step 0b item 6), opened on `?v=`, `?owner=` and `?id=`
 * as the page is: the queue, the window of it the column lists, and the open entry with its
 * checks. The page renders it, and Ask reads it through the review view.
 */
export function reviewPage(db: Db, query: { v?: unknown; owner?: unknown; id?: unknown }) {
  const view = isReviewView(query.v) ? query.v : "all";
  const owner = typeof query.owner === "string" && query.owner ? query.owner : null;
  const queue = reviewQueue(db, view, undefined, { owner });
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
  const ids = queue.rows.map((r) => r.id);
  const requested = typeof query.id === "string" ? query.id : null;
  const at = requested ? ids.indexOf(requested) : 0;
  const currentId = requested ?? ids[0] ?? null;
  const detail = currentId ? loadContentDetail(db, currentId) : null;
  const start = Math.max(0, (at < 0 ? 0 : at) - 10);
  const shown = queue.rows.slice(start, start + REVIEW_WINDOW);
  const next = at >= 0 ? (ids[at + 1] ?? null) : (ids[0] ?? null);
  const prev = at > 0 ? ids[at - 1] : null;

  const item = detail?.item;
  const checks = item ? beforeApprove(db, item.content_item_id) : null;
  const flags = item ? (queue.rows[at]?.cleanup ?? []) : [];
  const alsoReview = item ? mustAlsoReview(item.domain_tags) : [];
  return { view, owner, queue, names, ids, at, currentId, detail, start, shown, next, prev, item, checks, flags, alsoReview };
}

export type ReviewPage = ReturnType<typeof reviewPage>;
