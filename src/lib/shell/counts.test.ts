import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { fixCount, railCounts } from "./counts";
import { teamViewer } from "@/lib/today/viewer";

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
    const c = railCounts(db, teamViewer());
    expect(c).toMatchObject({ rfps: 1, intake: 1, review: 1, inbox: 0 });
    expect(c.today).toBeGreaterThanOrEqual(0);
  });

  it("counts Data to fix rows for the Insights tab, and counts again when an RFP is written", () => {
    const db = openDb(":memory:");
    const now = new Date("2026-10-28T18:00:00Z");
    db.insert(S.rfp_opportunities).values({ rfp_name: "No value", issuer_name: "A", lifecycle_state: "drafting", proposal_writer_ids: ["neil.reforsado"] }).run();
    expect(fixCount(db, now)).toBe(1);
    db.insert(S.rfp_opportunities).values({ rfp_name: "No writer", issuer_name: "B", lifecycle_state: "drafting", estimated_total_value_usd: 1 }).run();
    expect(fixCount(db, now)).toBe(2);
    expect(railCounts(db, teamViewer(), now).fix).toBe(2);
  });
});
