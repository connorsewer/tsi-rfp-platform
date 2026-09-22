import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { content_items, verification_ledger, workflow_events } from "./schema";
import { promoteContentItem } from "./trust";

describe("promoteContentItem", () => {
  it("writes the ledger, the status and the event together, and requires an actor", () => {
    const db = openDb(":memory:");
    const item = db
      .insert(content_items)
      .values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "x", content_hash: "h", origin: "responsive_export", origin_ref: "1" })
      .returning()
      .get();
    expect(item.trust_status).toBe("imported_unreviewed");
    expect(() => promoteContentItem(db, { content_item_id: item.content_item_id, to: "approved_trusted", actor_id: " " })).toThrow();
    const ledger = promoteContentItem(db, { content_item_id: item.content_item_id, to: "approved_trusted", actor_id: "nikki.parker", note: "checked with infosec" });
    expect(ledger.from_trust_status).toBe("imported_unreviewed");
    expect(db.select().from(content_items).get()!.trust_status).toBe("approved_trusted");
    expect(db.select().from(verification_ledger).all()).toHaveLength(1);
    expect(db.select().from(workflow_events).all()[0].event_type).toBe("content.trust_status_changed");
  });
});
