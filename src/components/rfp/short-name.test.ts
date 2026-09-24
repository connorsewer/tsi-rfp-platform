import { describe, expect, it } from "vitest";
import { rfpShortName } from "./short-name";

describe("rfpShortName", () => {
  it("uses the issuer's initials and the solicitation number", () => {
    expect(rfpShortName({ rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26" })).toBe("SGI RFP 26-26");
  });
  it("reads a number written into the name and keeps a two-word issuer whole", () => {
    expect(rfpShortName({ rfp_name: "Denver Health RFP No. 1190 AR Outsourcing", issuer_name: "Denver Health", solicitation_number: null })).toBe("Denver Health RFP 1190");
  });
  it("cuts a long name on a word", () => {
    expect(rfpShortName({ rfp_name: "Unity Health Primary & Secondary Bad Debt RFP", issuer_name: "Unity Health", solicitation_number: null })).toBe("Unity Health Primary & Secondary Bad…");
  });
});
