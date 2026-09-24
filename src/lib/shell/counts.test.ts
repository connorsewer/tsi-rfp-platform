import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { railCounts } from "./counts";

describe("railCounts", () => {
  it("counts active RFPs, intake waiting on a person and items in review", () => {
    const db = openDb(":memory:");
    db.insert(S.rfp_opportunities).values([
      { rfp_name: "Open", issuer_name: "A" },
      { rfp_name: "Closed", issuer_name: "B", lifecycle_state: "lost_closed" },
    ]).run();
    db.insert(S.intake_events).values([{ source_channel: "shared_mailbox" }, { source_channel: "shared_mailbox", state: "classified", review_outcome: "routed" }]).run();
    db.insert(S.content_items).values([
      { title: "a", content_type: "fact", content_text_or_reference: "a", content_hash: "a", origin: "kb_wiki", trust_status: "review_needed" },
      { title: "b", content_type: "fact", content_text_or_reference: "b", content_hash: "b", origin: "kb_wiki" },
    ]).run();
    const c = railCounts(db, "nikki.parker");
    expect(c).toMatchObject({ rfps: 1, intake: 1, review: 1, inbox: 0 });
    expect(c.today).toBeGreaterThanOrEqual(0);
  });
});
