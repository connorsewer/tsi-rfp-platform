import { and, eq, inArray, notExists } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, verification_ledger } from "@/lib/domain/schema";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { recordEvent } from "@/lib/domain/events";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { txDb } from "@/lib/domain/tx";

export { APPROVED_TRUST };

/**
 * Takes an approved item back to review_needed with a ledger row and an event. Promotion is
 * always human (`promoteContentItem`); a demotion only removes trust, so a system actor may do it.
 * Returns false when the item is not approved.
 */
export function demoteToReview(db: Db, input: { content_item_id: string; actor_id: string; note: string; correlation_id: string }): boolean {
  return db.transaction((tx) => {
    const item = tx.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
    if (!item || !(APPROVED_TRUST as readonly string[]).includes(item.trust_status)) return false;
    const ledger = tx
      .insert(verification_ledger)
      .values({ content_item_id: item.content_item_id, from_trust_status: item.trust_status, to_trust_status: "review_needed", actor_id: input.actor_id, note: input.note })
      .returning()
      .get();
    tx.update(content_items).set({ trust_status: "review_needed" }).where(eq(content_items.content_item_id, item.content_item_id)).run();
    refreshAnswerLinks(txDb(tx), [item.content_item_id]);
    recordEvent(tx, {
      correlation_id: input.correlation_id,
      event_type: "content.trust_status_changed",
      previous_state: item.trust_status,
      new_state: "review_needed",
      actor_type: "system",
      actor_id: input.actor_id,
      reason: input.note,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { ledger_id: ledger.ledger_id },
    });
    return true;
  });
}

/** A7: an approved item with no ledger row has nobody on record as approving it. Returns the demoted ids. */
export function demoteUnledgeredTrust(db: Db, correlation_id = `demote-unledgered-${Date.now()}`): string[] {
  const ids = db
    .select({ id: content_items.content_item_id })
    .from(content_items)
    .where(
      and(
        inArray(content_items.trust_status, [...APPROVED_TRUST]),
        notExists(db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, content_items.content_item_id))),
      ),
    )
    .all()
    .map((r) => r.id);
  for (const content_item_id of ids) {
    demoteToReview(db, {
      content_item_id,
      actor_id: "retrieve.demoteUnledgeredTrust",
      note: "Approved with no verification ledger row, so nobody is on record as approving it.",
      correlation_id,
    });
  }
  return ids;
}
