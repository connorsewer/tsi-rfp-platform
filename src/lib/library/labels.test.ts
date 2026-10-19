import { describe, expect, it } from "vitest";
import { label } from "@/lib/rfp/labels";
import { lobLabel, lobText } from "@/lib/library/labels";

describe("the OTHER line of business", () => {
  it("reads Company-wide in the library", () => {
    expect(lobLabel("OTHER")).toBe("Company-wide");
    expect(lobText(["ARM", "OTHER"])).toBe("ARM, Company-wide");
  });

  it("keeps Other on an RFP", () => {
    expect(label("OTHER")).toBe("Other");
  });
});
