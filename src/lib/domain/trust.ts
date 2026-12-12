import { eq } from "drizzle-orm";
import type { Db } from "./db";
import type { TRUST_STATUS } from "./enums";
import { content_items, verification_ledger } from "./schema";
import { nextRecheckAfter } from "@/lib/library/review-cadence";
import { recordEvent } from "@/lib/domain/events";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { txDb } from "@/lib/domain/tx";

type TrustStatus = (typeof TRUST_STATUS)[number];

const IN_USE = new Set<TrustStatus>(["approved_trusted", "approved_with_conditions", "reference_only"]);

/**
 * The only writer of `content_items.trust_status` after import (BR-013; always-human list:
 * "content promotion to trusted"). Writes the ledger row, the status, and the workflow event
 * in one transaction. Importers set the status on insert only and never change it.
 */
export function promoteContentItem(
  db: Db,
  input: { content_item_id: string; to: TrustStatus; actor_id: string; note?: string; correlation_id?: string },
) {
  if (!input.actor_id.trim()) throw new Error("promoteContentItem: a human actor_id is required");
  return db.transaction((tx) => {
    const item = tx.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
    if (!item) throw new Error(`promoteContentItem: no content item ${input.content_item_id}`);
    const ledger = tx
      .insert(verification_ledger)
      .values({ content_item_id: item.content_item_id, from_trust_status: item.trust_status, to_trust_status: input.to, actor_id: input.actor_id, note: input.note ?? null })
      .returning()
      .get();
    // D-023: an answer a writer can cite comes round again on its subject area's cadence.
    // Documents keep the valid-through date from their filename (D-021).
    const next_review_due_at =
      item.content_type === "attachment" ? item.next_review_due_at : IN_USE.has(input.to) ? nextRecheckAfter(ledger.at, item.domain_tags, item.review_cadence) : null;
    // A trust decision settles an expert's "can't support" verdict, whichever way it went.
    const { expert_hold: hold, ...metadata } = (item.metadata ?? {}) as Record<string, unknown>;
    tx.update(content_items)
      .set({ trust_status: input.to, last_reviewed_at: ledger.at, approver_id: input.actor_id, next_review_due_at, ...(hold ? { metadata } : {}) })
      .where(eq(content_items.content_item_id, item.content_item_id))
      .run();
    refreshAnswerLinks(txDb(tx), [item.content_item_id]);
    recordEvent(tx, {
      correlation_id: input.correlation_id ?? ledger.ledger_id,
      event_type: "content.trust_status_changed",
      previous_state: item.trust_status,
      new_state: input.to,
      actor_type: "user",
      actor_id: input.actor_id,
      reason: input.note ?? null,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      // What the act replaced, so a person can undo it straight after (D-049).
      metadata: { ledger_id: ledger.ledger_id, before: { last_reviewed_at: item.last_reviewed_at, approver_id: item.approver_id, next_review_due_at: item.next_review_due_at, ...(hold ? { expert_hold: hold } : {}) } },
    });
    return ledger;
  });
}

/**
 * D-613. A trust change that is not a review: a file replaced by a newer copy, by a person or by the folder
 * import's version rule, and an older copy that is current again. Like every trust change it writes the
 * ledger row, the status and the event together (BR-013), so the history never misses a move. It leaves the
 * review date and the approver alone, because nobody reviewed the words. False when the item is gone or
 * already in `to`.
 */
export function moveTrustStatus(
  db: Db,
  input: { content_item_id: string; to: TrustStatus; actor_id: string; actor_type: "user" | "system"; note: string; correlation_id: string; metadata?: Record<string, unknown> },
): boolean {
  return db.transaction((tx) => {
    const item = tx.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
    if (!item || item.trust_status === input.to) return false;
    const ledger = tx
      .insert(verification_ledger)
      .values({ content_item_id: item.content_item_id, from_trust_status: item.trust_status, to_trust_status: input.to, actor_id: input.actor_id, note: input.note })
      .returning()
      .get();
    tx.update(content_items).set({ trust_status: input.to }).where(eq(content_items.content_item_id, item.content_item_id)).run();
    refreshAnswerLinks(txDb(tx), [item.content_item_id]);
    recordEvent(tx, {
      correlation_id: input.correlation_id,
      event_type: "content.trust_status_changed",
      previous_state: item.trust_status,
      new_state: input.to,
      actor_type: input.actor_type,
      actor_id: input.actor_id,
      reason: input.note,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { ledger_id: ledger.ledger_id, ...input.metadata },
    });
    return true;
  });
}
