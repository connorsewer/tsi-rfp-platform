import { and, eq, gte } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { submission_receipts } from "@/lib/domain/schema";

/**
 * D-566 (Connor, 23 Nov): only what TSI sent feeds the library. An answer approved while a bid is drafted is not final,
 * since the last edits often happen in Word, so an RFP's answers reach From RFPs and the carry (D-226) only once its
 * submission receipt names them. The other feed, a proposal sent outside Signet, comes in through "Add a submitted
 * proposal" (`shipped_answers`). This is the one place that says which RFP answers were sent.
 *
 * `since` is the carry's own cut-off (`CARRY_STARTS`): it never writes an old receipt into the library by itself. From
 * RFPs takes every receipt.
 */
export function sentAnswerIds(db: Db, opts: { rfp_id?: string; since?: string } = {}): Set<string> {
  const rows = db
    .select({ ids: submission_receipts.shipped_response_item_ids })
    .from(submission_receipts)
    .where(and(opts.since ? gte(submission_receipts.submitted_at, opts.since) : undefined, opts.rfp_id ? eq(submission_receipts.rfp_id, opts.rfp_id) : undefined))
    .all();
  return new Set(rows.flatMap((r) => r.ids));
}
