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
  return new Set(sentBy(db, opts).keys());
}

/**
 * D-572: each sent answer and the newest live receipt that names it. The carry tags its write with that receipt, so taking a
 * receipt back reverses only what it alone sent.
 */
export function sentBy(db: Db | Tx, opts: { rfp_id?: string; since?: string } = {}): Map<string, string> {
  const out = new Map<string, string>();
  // Newest first, so the first receipt to name an answer is the newest.
  for (const r of liveReceipts(db, opts)) for (const id of r.shipped_response_item_ids) if (!out.has(id)) out.set(id, r.submission_receipt_id);
  return out;
}
