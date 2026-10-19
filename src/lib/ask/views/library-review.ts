import { REVIEW_WINDOW, reviewPage } from "@/lib/library/review-page";
import { actorName } from "@/lib/shell/people";
import { imagesAsWords } from "@/lib/media/reads";
import { defineView } from "../view";
import { entryWords } from "./library";
import { flagOf } from "./library-inbox";
import { sentSinceCached, usedOf } from "@/lib/library/used";

/**
 * Library › To review (D-049), opened on `?v=`, `?owner=` and `?id=` as the page is: the queue's
 * counts, the stretch of it the column lists, and the open entry with its facts, its words and
 * what to check before approving. An unreviewed import's title and words, and the claims the
 * checks quote from them, come back marked.
 */
export const libraryReviewView = defineView({
  route: "/content/review",
  title: "To review",
  read: ({ db, search }) => {
    const p = reviewPage(db, { v: search.get("v") ?? undefined, owner: search.get("owner") ?? undefined, id: search.get("id") ?? undefined });
    const { queue, item, detail, checks } = p;
    const name = (id: string | null | undefined) => (id ? actorName(id, p.names) : null);
    const sent = item ? queue.evidence.get(item.content_item_id) : undefined;
    const words = (text: string) => (item ? entryWords(item.trust_status, text) : null);
    return {
      view: p.view,
      owner: name(p.owner),
      counts: queue.counts,
      queue: {
        before: p.start,
        entries: p.shown.map((r) => ({ id: r.id, title: entryWords(r.trust, r.title), trust: r.trust, used: r.used, on_used_3x_list: r.heavy, sent_in_bids: queue.evidence.get(r.id)?.bids ?? null })),
        after: Math.max(0, p.ids.length - p.start - REVIEW_WINDOW),
      },
      open:
        item && detail
          ? {
              id: item.content_item_id,
              title: words(item.title),
              trust: item.trust_status,
              version: item.version,
              place: p.at >= 0 ? { at: p.at + 1, of: p.ids.length } : null,
              type: item.content_type,
              topics: item.domain_tags,
              lines_of_business: item.line_of_business_tags,
              used: usedOf(item, sentSinceCached(db).get(item.content_item_id)).total || item.usage_count,
              sent: sent ? { bids: sent.bids, won: sent.won, last: sent.last_shipped } : null,
              sources: detail.sources.length,
              last_checked: item.last_reviewed_at ? { at: item.last_reviewed_at, by: name(item.approver_id) } : null,
              conditions: detail.conditions,
              replaced: !!item.metadata?.superseded_by || item.trust_status === "superseded",
              same_as: detail.refine?.duplicate_of ?? null,
              also_review: p.alsoReview,
              cleanup: p.flags,
              // D-234: a picture the AI has read reads as "[Graphic: what it shows]".
              text: words(imagesAsWords(db, item.content_text_or_reference, item.metadata)),
              before_approve: checks
                ? {
                    blocking: checks.blocking,
                    figures_read: checks.numbers,
                    notes: checks.notes,
                    flags: checks.flags.map((f) => flagOf(f, words)),
                  }
                : null,
            }
          : null,
      next: p.next,
      previous: p.prev,
    };
  },
});
