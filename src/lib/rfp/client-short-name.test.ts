import { describe, expect, it } from "vitest";
import { withClient } from "@/lib/export/proposal/word-fields";
import { shortNameAs } from "./client-short-name";

describe("the short name for where it stands (D-415)", () => {
  it("reads \"the City\" as stored inside a sentence, with a capital at the start, and without \"the\" in a header", () => {
    expect(shortNameAs("the City", "sentence")).toBe("the City");
    expect(shortNameAs("the City", "start")).toBe("The City");
    expect(shortNameAs("the City", "header")).toBe("City");
  });
  it("leaves \"FAU\" and \"St. Louis\" as they are everywhere", () => {
    for (const at of ["sentence", "start", "header"] as const) {
      expect(shortNameAs("FAU", at)).toBe("FAU");
      expect(shortNameAs("St. Louis", at)).toBe("St. Louis");
    }
  });
  it("fills [Client Name] with a capital only where a sentence or line starts", () => {
    expect(withClient("[Client Name] receives a report. TSI sends it to [Client Name] each month.\n[ClientName] reviews it.", "the City")).toBe(
      "The City receives a report. TSI sends it to the City each month.\nThe City reviews it.",
    );
    expect(withClient("TSI serves [Client Name].", "FAU")).toBe("TSI serves FAU.");
    expect(withClient("Offices across the U.S. [Client Name] uses.", "the City")).toBe("Offices across the U.S. the City uses.");
    expect(withClient("Acme Inc. [Client Name] uses.", "the City")).toBe("Acme Inc. the City uses.");
    expect(withClient("We provide:\n- [Client Name] reports\n## [Client Name] team", "the City")).toBe("We provide:\n- The City reports\n## The City team");
    expect(withClient("TSI serves [Client Name].", "")).toBe("TSI serves [Client Name].");
  });
});
