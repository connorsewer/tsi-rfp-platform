import { describe, expect, it } from "vitest";
import { obligationPhrase } from "./obligation";

describe("obligationPhrase", () => {
  it.each([
    "Proposals must be submitted through the portal.",
    "Bidders will provide three references.",
    "The vendor is required to carry insurance.",
    "Respondents shall attach a signed form.",
    "Failure to sign the form disqualifies the bid.",
    "Each firm is required to disclose conflicts.",
    "The Contractor agrees to indemnify the Company.",
  ])("finds the obligation in %s", (text) => {
    expect(obligationPhrase(text)).toBeTruthy();
  });

  it.each(["The University shall pay invoices within 30 days.", "The University may cancel this ITN.", "Florida Atlantic University is located in Boca Raton.", "Prices are held for 90 days."])("leaves %s alone", (text) => {
    expect(obligationPhrase(text)).toBeNull();
  });

  it("returns the sentence it is in, on one line, cut at 120 characters", () => {
    expect(obligationPhrase("Background paragraph.\nProposals must be submitted through the portal.")).toBe("Proposals must be submitted through the portal.");
    expect(obligationPhrase(`Bidders must ${"x ".repeat(100)}.`)!.length).toBe(121);
  });
});
