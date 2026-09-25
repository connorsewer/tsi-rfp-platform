import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, response_items, type GovernanceFlag } from "@/lib/domain/schema";
import { expertReply, isExpertReplyId } from "@/lib/retrieve/expert-replies";

/**
 * WO-governance item 3. What the cited library items' trust status means for this
 * draft. Reads only: the one writer of `trust_status` stays `promoteContentItem`
 * (BR-013, always-human list).
 */

const GREEN = new Set(["approved_trusted", "approved_with_conditions"]);
const RED = new Set(["stale", "superseded", "archived", "rejected"]);

export function trustFlags(db: Db, response_item: typeof response_items.$inferSelect): GovernanceFlag[] {
  const ids = response_item.source_content_item_ids;
  if (ids.length === 0) return [];
  const items = db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all();
  const byId = new Map(items.map((i) => [i.content_item_id, i] as const));

  return ids.map((content_item_id) => {
    const item = byId.get(content_item_id);
    if (isExpertReplyId(content_item_id)) {
      const reply = expertReply(db, content_item_id);
      return {
        kind: "trust_status",
        verdict: "amber",
        claim_text: reply?.title ?? "Expert reply",
        source_id: content_item_id,
        detail: reply
          ? `Not approved: ${reply.title} isn't in the library yet. Its owner reviews it once it's added from the Library Inbox.`
          : "The cited expert reply was changed or removed, so it cannot be read.",
      };
    }
    if (!item)
      return { kind: "trust_status", verdict: "amber", claim_text: content_item_id, source_id: content_item_id, detail: "The cited library item is gone, so its trust status cannot be read." };
    const status = item.trust_status;
    const verdict: GovernanceFlag["verdict"] = GREEN.has(status) ? "green" : RED.has(status) ? "red" : "amber";
    const detail = GREEN.has(status)
      ? `Approved (${status}): ${item.title}`
      : RED.has(status)
        ? `${status}: ${item.title} is not usable as a source until someone re-approves it.`
        : `Not approved: ${status}. ${item.title}`;
    return { kind: "trust_status", verdict, claim_text: item.title, source_id: content_item_id, detail };
  });
}
