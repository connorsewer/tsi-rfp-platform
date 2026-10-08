import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { answerRows } from "./answers";

describe("answerRows' Needs me", () => {
  it("reads a question as mine when its owner is the person's People row, as Today does", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Issuer" }).returning().get();
    const maya = db.insert(S.people).values({ name: "Maya Chen" }).returning().get();
    db.insert(S.requirements).values([
      { rfp_id: rfp.rfp_id, requirement_text: "Describe your escalation path.", normalized_requirement: "escalation", category: "service", kind: "question", ordinal: 0, source_label: "1.1", proposed_domain_owner_id: maya.person_id },
      { rfp_id: rfp.rfp_id, requirement_text: "Describe your staffing.", normalized_requirement: "staffing", category: "service", kind: "question", ordinal: 1, source_label: "1.2" },
    ]).run();
    const rows = answerRows(db, rfp.rfp_id, [maya.person_id, "maya.chen"]);
    expect(rows.filter((r) => r.mine).map((r) => r.label)).toEqual(["1.1"]);
  });
});
