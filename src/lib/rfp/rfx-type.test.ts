import { describe, expect, it } from "vitest";
import { crmRfxWord, readRfxType, rfxTypeLabel, RFX_TYPE_OPTIONS } from "./rfx-type";

describe("RFP type", () => {
  it("reads Zoho's picklist words and the app's values", () => {
    expect(readRfxType("Sources Sought")).toBe("sources_sought");
    expect(readRfxType(" RFQ ")).toBe("rfq");
    expect(readRfxType("rfi")).toBe("rfi");
    expect(readRfxType("unknown")).toBeNull();
    expect(readRfxType("")).toBeNull();
    expect(readRfxType(null)).toBeNull();
  });

  it("labels in Zoho's words, in Zoho's order", () => {
    expect(rfxTypeLabel("sources_sought")).toBe("Sources Sought");
    expect(rfxTypeLabel("unknown")).toBeNull();
    expect(RFX_TYPE_OPTIONS.map((o) => o.label)).toEqual(["IFB", "ITB", "ITN", "RFI", "RFP", "CSP", "RFQ", "Sources Sought", "Other"]);
  });

  it("gives the CRM a word its picklist has: Other for a CSP (D-583)", () => {
    expect(crmRfxWord("csp")).toBe("Other");
    expect(crmRfxWord("sources_sought")).toBe("Sources Sought");
    expect(crmRfxWord(null)).toBeNull();
  });
});
