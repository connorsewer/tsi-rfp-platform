import { describe, expect, it } from "vitest";
import { answerFields, answerOf, guessAnswer, SIGNET, signetAnswer } from "./file-answer";

describe("guessAnswer (D-384)", () => {
  it("guesses only from a clear cue in the name", () => {
    expect(guessAnswer("Attachment B - OCC Sample Agreement.docx", true)).toBe("terms");
    expect(guessAnswer("Exhibit C Price Proposal Form.xlsx", true)).toBe("form");
    expect(guessAnswer("Addendum 2.pdf", true)).toBe("addendum");
    expect(guessAnswer("Vendor Questions and Answers.pdf", true)).toBe("addendum");
    expect(guessAnswer("RFP 2026-14 Collection Agency Services.pdf", false)).toBe("rfp");
    expect(guessAnswer("Budget.xlsx", false)).toBe("form");
    expect(guessAnswer("scan0001.pdf", false)).toBeNull();
  });

  it("does not guess where a wrong guess drops or doubles requirements", () => {
    expect(guessAnswer("OCC RFP Collection Agency Services REVISED 11-2.pdf", true)).toBeNull();
    expect(guessAnswer("OCC RFP Collection Agency Services REVISED 11-2.pdf", false)).toBeNull();
    expect(guessAnswer("RFP Collection Agency Services.pdf", true)).toBeNull();
    expect(guessAnswer("RFP for Contract Services.pdf", false)).toBeNull();
    // An attachment can hold requirements, so it is not guessed as a form (Code review, 4 Nov).
    expect(guessAnswer("Attachment A - Scope of Work.pdf", false)).toBeNull();
    expect(guessAnswer("RFP Attachment A - Scope of Work.pdf", true)).toBeNull();
    expect(guessAnswer("Exhibit 2.pdf", true)).toBeNull();
  });

  it("does not read 'information' as a form", () => {
    expect(guessAnswer("Request for Information - Payroll.pdf", false)).toBe("rfp");
  });
});

describe("answerFields and answerOf", () => {
  it("round-trips each answer through the stored fields", () => {
    expect(answerFields("terms")).toEqual({ kind: "", type: "terms", requirements: true });
    expect(answerFields("addendum")).toEqual({ kind: "", type: "addendum", requirements: false });
    expect(answerFields("contract")).toEqual({ kind: "contract", type: null, requirements: false });
    expect(answerOf({ document_type: "terms", version_status: "current", reads_requirements: true })).toBe("terms");
    expect(answerOf({ document_type: "solicitation", version_status: "current", reads_requirements: true })).toBe("rfp");
    expect(answerOf({ document_type: "addendum", version_status: "addendum", reads_requirements: false })).toBe("addendum");
    expect(answerOf({ document_type: "pricing_form", version_status: "current", reads_requirements: false })).toBe("form");
    expect(answerOf({ document_type: "tsi_prior_response", version_status: "reference", reads_requirements: false })).toBe("past_bid");
  });
});

describe("signetAnswer (item 4 S1)", () => {
  it("reads every file with no clear type, and leaves out only an addendum and a form that is not a workbook", () => {
    expect(signetAnswer("solicitation", "RFP.pdf")).toBe("rfp");
    expect(signetAnswer("questionnaire", "Questions.docx")).toBe("rfp");
    expect(signetAnswer("attachment", "Exhibit B.pdf")).toBe("rfp");
    expect(signetAnswer("unknown", "scan0001.pdf")).toBe("rfp");
    expect(signetAnswer("statement of work", "SOW.pdf")).toBe("rfp");
    expect(signetAnswer("terms", "scan0001.pdf")).toBe("terms");
    expect(signetAnswer("terms", "Terms.xlsx")).toBe("terms");
    expect(signetAnswer("addendum", "Addendum 2.pdf")).toBe("addendum");
    expect(signetAnswer("pricing_form", "Price form.pdf")).toBe("form");
    expect(signetAnswer("submission_form", "Signature page.docx")).toBe("form");
    expect(signetAnswer("pricing_form", "Price sheet.xlsx")).toBe("rfp");
    expect(signetAnswer("submission_form", "Vendor form.XLS")).toBe("rfp");
    expect(signetAnswer("addendum", "Q&A.xlsx")).toBe("rfp");
  });

  it("leaves the fields to Signet when nobody pressed a choice", () => {
    expect(answerFields(SIGNET)).toEqual({ kind: "", type: null, requirements: null });
  });
});
