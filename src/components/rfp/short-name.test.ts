import { describe, expect, it } from "vitest";
import { rfpShortName } from "./short-name";

describe("rfpShortName", () => {
  it("uses the issuer's initials and the solicitation number", () => {
    expect(rfpShortName({ rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26" })).toBe("SGI RFP 26-26");
  });
  it("reads a number written into the name and keeps a two-word issuer whole", () => {
    expect(rfpShortName({ rfp_name: "Denver Health RFP No. 1190 AR Outsourcing", issuer_name: "Denver Health", solicitation_number: null })).toBe("Denver Health RFP 1190");
  });
  it("doesn't double RFP when the number already starts with it", () => {
    expect(rfpShortName({ rfp_name: "Collections Management Services", issuer_name: "Colorado Medicaid Resources", solicitation_number: "RFP-2026-117" })).toBe("CMR RFP-2026-117");
    expect(rfpShortName({ rfp_name: "Recovery Services", issuer_name: "City of Regina", solicitation_number: "RFQ 55" })).toBe("City of Regina RFQ 55");
    expect(rfpShortName({ rfp_name: "Parking citations", issuer_name: "City of Regina", solicitation_number: "RFPS-9" })).toBe("City of Regina RFP RFPS-9");
  });
  it("cuts a long name on a word", () => {
    expect(rfpShortName({ rfp_name: "Unity Health Primary & Secondary Bad Debt RFP", issuer_name: "Unity Health", solicitation_number: null })).toBe("Unity Health Primary & Secondary Bad…");
  });
});
