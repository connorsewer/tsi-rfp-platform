import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { liveReceipts } from "@/lib/export/receipts";

/**
 * D-566: only what TSI sent feeds the library. An answer approved while a bid is drafted is not final,
 * since the last edits often happen in Word, so an RFP's answers reach From RFPs and the carry (D-226) only once its
 * submission receipt names them. The other feed, a proposal sent outside Signet, comes in through "Add a submitted
 * proposal" (`shipped_answers`). This is the one place that says which RFP answers were sent.
 *
 * `since` is the carry's own cut-off (`CARRY_STARTS`): it never writes an old receipt into the library by itself. From
 * RFPs takes every receipt.
 */
export function sentAnswerIds(db: Db | Tx, opts: { rfp_id?: string; since?: string } = {}): Set<string> {
  return new Set(liveReceipts(db, opts).flatMap((r) => r.shipped_response_item_ids));
}
