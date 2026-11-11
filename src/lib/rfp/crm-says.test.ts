import { describe, expect, it } from "vitest";
import { crmWordFor } from "./crm-says";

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
});
