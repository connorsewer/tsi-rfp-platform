import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { libraryUsed, needsReview } from "@/lib/draft/library-used";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * Draft › Library used: every library entry this RFP's answers cite, its trust, who cites it, and
 * what wants a review. An unreviewed import's title comes back marked.
 */
export const libraryUsedView = defineView({
  route: "/rfps/[rfp_id]/drafting/library",
  title: "Library used",
  read: ({ db, params }) => {
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, params.rfp_id)).get()) return null;
    const { rows, answers } = libraryUsed(db, params.rfp_id);
    return {
      answers_citing: answers,
      entries: rows.map((r) => ({
        id: r.id,
        title: entryWords(r.trust_status, r.title),
        type: r.content_type,
        version: r.version,
        trust: r.trust_status,
        topics: r.domain_tags,
        owner: r.owner,
        last_checked: r.last_reviewed_at,
        cited_by: r.cited_by.map((c) => c.label),
        changed_since_cited: r.changed_since_cited,
        only_in_losses: r.losses_only,
        review_requested: r.review,
        wants_review: needsReview(r),
      })),
    };
  },
});
