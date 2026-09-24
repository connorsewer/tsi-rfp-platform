import { describe, expect, it } from "vitest";
import { blanksIn, normalizeClientField, parseLabel, splitTitleLabel, tidyEntry, writtenFor } from "./tidy";

describe("tidy (D-045)", () => {
  it("takes known labels off the title and leaves other dashes alone", () => {
    expect(splitTitleLabel("GENERAL - Debt Collection State Licenses")).toEqual({ title: "Debt Collection State Licenses", labels: {} });
    expect(splitTitleLabel("HR TSI CANADA - describe your hiring process")).toEqual({
      title: "Describe your hiring process",
      labels: { section: "HR", line: "TSI_CANADA" },
    });
    expect(splitTitleLabel("Energy & Utilities (DebtNext) - Pricing?").labels).toEqual({ market: "Energy & Utilities", line: "DEBTNEXT" });
    expect(splitTitleLabel("b. Government - Experience").labels).toEqual({
      market: "Government",
    });
    expect(splitTitleLabel("First Placements and Second Placements/Litigation - Prior Experience").labels).toBeNull();
    expect(splitTitleLabel("Healthcare: Kroger reference").labels).toBeNull();
    expect(parseLabel("Healthcare (Nowhere)")).toBeNull();
  });

  it("writes the client field one way, and finds blanks and the client an answer was written for", () => {
    expect(normalizeClientField("[Client Name], [CLIENTNAME], [ClientNmae], [CllientName] and [ClientName]")).toEqual({
      text: "[ClientName], [ClientName], [ClientName], [ClientName] and [ClientName]",
      changed: 4,
    });
    expect(blanksIn("TSI has XXX staff. Contact [INSERT NAME] per [page XX]; see [image] and [ClientName].")).toEqual(["XXX", "[INSERT NAME]", "[page XX]"]);
    expect(writtenFor("audits\nSource: CarMax\nsource:  Royal Bank of Canada ")).toEqual(["CarMax", "Royal Bank of Canada"]);
  });

  it("keeps the original question as an alternate when the title changes, once", () => {
    const t = tidyEntry({
      question: "ARM - What is your  history?",
      answer: "Since 1970.",
      tags: "",
      alternates: "Company history",
      alert: "",
    });
    expect(t.title).toBe("What is your history?");
    expect(t.alternates).toBe("Company history\nARM - What is your  history?");
    expect(t.metadata).toEqual({ labels: { line: "ARM" } });
    const same = tidyEntry({
      question: "What is your history?",
      answer: "Since 1970.",
      tags: "",
      alternates: "",
      alert: "",
    });
    expect(same.alternates).toBe("");
    expect(same.usage_conditions).toBeNull();
  });
});
