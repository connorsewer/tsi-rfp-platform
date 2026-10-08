import { describe, expect, it } from "vitest";
import { lobFilter } from "@/lib/draft/draft";
import { RFP_LINES, entityForLine, otherCompanyNamed, otherCompanyTags, splitSuggestedLine } from "./entity";

describe("entity (D-041)", () => {
  it("keeps TSI Canada out of a new RFP's lines and reads it as the entity", () => {
    expect(RFP_LINES).not.toContain("TSI_CANADA");
    expect(splitSuggestedLine("TSI_CANADA")).toEqual({ entity: "TSI_CANADA", lob: "" });
    expect(splitSuggestedLine("ARM")).toEqual({ entity: "TSI", lob: "ARM" });
    expect(splitSuggestedLine(null)).toEqual({ entity: "TSI", lob: "" });
  });

  it("derives the entity a line implies, TSI otherwise", () => {
    expect(entityForLine("LOAN_SERVICING")).toBe("UAS");
    expect(entityForLine("DEBTNEXT")).toBe("DEBTNEXT");
    expect(entityForLine("HCRCM")).toBe("TSI");
  });

  it("lets a TSI Canada bid draw on Canadian library answers", () => {
    expect(lobFilter("ARM", "TSI_CANADA")).toEqual(["ARM", "TSI_CANADA", "OTHER"]);
    expect(lobFilter("ARM", "TSI")).toEqual(["ARM", "OTHER"]);
  });
});

describe("another TSI company's material", () => {
  it("leaves the other sisters' tags out of a bid, never the bidder's own", () => {
    expect(otherCompanyTags("DEBTNEXT", "ARM")).toEqual(["TSI_CANADA", "VETVANTAGE"]);
    expect(otherCompanyTags("TSI", "DEBTNEXT")).toEqual(["TSI_CANADA", "VETVANTAGE"]);
    expect(otherCompanyTags("TSI_CANADA", "ARM")).toEqual(["DEBTNEXT", "VETVANTAGE"]);
    expect(otherCompanyTags("TSI", "ARM")).toEqual(["TSI_CANADA", "DEBTNEXT", "VETVANTAGE"]);
  });

  it("names the other company a source talks about", () => {
    expect(otherCompanyNamed("TSI Canada's Toronto team handles disputes.", "DEBTNEXT", "ARM")).toBe("TSI Canada");
    expect(otherCompanyNamed("DebtNext's platform tracks every placement.", "DEBTNEXT", "ARM")).toBeNull();
    expect(otherCompanyNamed("TSI serves 1,000 clients.", "DEBTNEXT", "ARM")).toBeNull();
  });
});
