import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { answerDetail } from "./answers";

describe("answerDetail's checks", () => {
  it("say the fact's proof as Facts says it now, not as it stood when the answer was checked", () => {
    const db = openDb(":memory:");
    db.insert(S.facts_registry).values({ fact_id: "hc", label: "Company headcount", value_text: "10,000+", value_number: 10000, source: "demo_overlay", governance: "approved" }).run();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I" }).returning().get();
    const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "q", normalized_requirement: "q", category: "c", source_label: "4.01", kind: "question" }).returning().get();
    const stored = '"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+ (D1 overlay, pending sign-off).';
    db.insert(S.response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 1, response_text: "TSI has 4,900 employees.", governance_flags: [{ kind: "number_check", verdict: "red", claim_text: "4,900 employees", detail: stored, fact_id: "hc" }] })
      .run();
    const flags = answerDetail(db, rfp.rfp_id, req.requirement_id)!.item!.flags;
    expect(flags[0].detail).toBe('"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+.');
  });
});
