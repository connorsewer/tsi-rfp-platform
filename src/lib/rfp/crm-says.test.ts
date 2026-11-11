import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, rfp_opportunities } from "@/lib/domain/schema";
import { crmSentence, crmWordFor } from "./crm-says";
import { isWorked, workedRfpIds } from "./worked";

describe("crmWordFor (D-497, B17)", () => {
  const rec = (status: string | null, disposition: string | null = null) => ({ status, disposition });

  it("says the bid went out when the CRM is ahead of an open RFP", () => {
    expect(crmWordFor("drafting", rec("Submitted"))).toBe("went_out");
    expect(crmWordFor("decision_pending", rec("Submitted", "Won"))).toBe("went_out");
    expect(crmWordFor("final_qa", rec("Submitted", "Awaiting Outcome"))).toBe("went_out");
  });

  it("says TSI passed when the CRM passed on an open RFP", () => {
    expect(crmWordFor("drafting", rec("Pass", "Pass"))).toBe("passed");
  });

  it("gives the result for a sent RFP when the CRM has one", () => {
    expect(crmWordFor("awaiting_outcome", rec("Submitted", "Won"))).toBe("won");
    expect(crmWordFor("awaiting_outcome", rec("Submitted", "Lost"))).toBe("lost");
    expect(crmWordFor("awaiting_outcome", rec("Submitted"))).toBeNull();
  });

  it("says nothing when the CRM says no more than Signet, or the RFP is closed", () => {
    expect(crmWordFor("drafting", rec("In Progress - Analyst Assigned"))).toBeNull();
    expect(crmWordFor("drafting", rec("Determining Whether to Respond"))).toBeNull();
    expect(crmWordFor("won_closed", rec("Submitted", "Lost"))).toBeNull();
    expect(crmWordFor("withdrawn_closed", rec("Submitted"))).toBeNull();
    expect(crmWordFor("drafting", rec("Something new"))).toBeNull();
  });

  it("says it in Signet's words", () => {
    expect(crmSentence("went_out")).toBe("The CRM says it was submitted");
    expect(crmSentence("passed")).toBe("The CRM says TSI passed");
    expect(crmSentence("won")).toBe("The CRM says it was won");
  });
});

describe("workedRfpIds", () => {
  it("reads the same rule whole or scoped to some RFPs", () => {
    const db = openDb(":memory:");
    const a = db.insert(rfp_opportunities).values({ rfp_name: "A", issuer_name: "A" }).returning().get();
    const b = db.insert(rfp_opportunities).values({ rfp_name: "B", issuer_name: "B" }).returning().get();
    db.insert(package_items).values({ rfp_id: a.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "x" }).run();
    expect([...workedRfpIds(db)]).toEqual([a.rfp_id]);
    expect([...workedRfpIds(db, [b.rfp_id])]).toEqual([]);
    expect([...workedRfpIds(db, [a.rfp_id, b.rfp_id])]).toEqual([a.rfp_id]);
    expect(workedRfpIds(db, []).size).toBe(0);
    expect(isWorked(db, a.rfp_id)).toBe(true);
    expect(isWorked(db, b.rfp_id)).toBe(false);
  });
});
