import { eq } from "drizzle-orm";
import { pendingFor } from "@/lib/changes/proposed";
import { rfp_opportunities } from "@/lib/domain/schema";
import { changeRows } from "@/lib/export/changes-view";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * D-178. Draft › Proposed changes: every change still waiting on this RFP's answers, from the
 * drafting notes, the consistency pass, a writer or a Word copy, and whether each adds a claim TSI
 * can't make. The questions are the buyer's; an edited copy back from Word, and the authors it
 * names, are whoever edited it's; an unreviewed import's title is its document's. All come back marked.
 */
export const changesView = defineView({
  route: "/rfps/[rfp_id]/drafting/changes",
  title: "Proposed changes",
  read: ({ db, params }) => {
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, params.rfp_id)).get()) return null;
    return {
      changes: changeRows(db, pendingFor(db, params.rfp_id)).map((c) => {
        const word = c.source === "word";
        return {
          id: c.change_id,
          from: c.source,
          reason: c.reason,
          on: c.target_type === "response_item" ? { answer: c.label, question: outside("buyer_file", c.question) } : c.target_type === "proposal_field" ? { proposal: c.question } : { entry: entryWords(c.trust, c.question) },
          proposal: word ? outside("word_upload", c.editable) : c.editable,
          authors: word ? outside("word_upload", c.authors.join(", ")) : c.authors,
          base_version: c.base_version,
          current_version: c.current_version,
          // The answer or entry moved on after the proposal was made: read it against what's there now.
          moved_on: c.current_text !== null,
          // D-086: claims TSI can't make that the change would add; accepting refuses (blocked_claim) until they are edited out. The certification check's own matches, from a closed set of words, so they read as they are.
          blocked: c.blocked,
          decision: c.decision,
        };
      }),
    };
  },
});
