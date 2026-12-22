import { describe, expect, it } from "vitest";
import { bidOf, isResponseFile, parseProposalXml } from "./proposals";

const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const table = (...rows: string[][]) => `<w:tbl>${rows.map((r) => `<w:tr>${r.map(cell).join("")}</w:tr>`).join("")}</w:tbl>`;
const doc = (...body: string[]) => `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body.join("")}</w:body></w:document>`;

describe("proposal pieces", () => {
  it("pairs each styled question with what follows it, up to the next question or section", async () => {
    const pieces = await parseProposalXml(
      doc(
        p("Contents", "TOCHeading"),
        p("SECTION 1 – COVER SHEET 3", "TOC1"),
        p("SECTION 2 – GENERAL INFORMATION", "Heading1"),
        p("Location of offices.", "TSIQuestionAlpha"),
        p("TSI is headquartered in Fort Washington, Pennsylvania.", "TSIBodyText"),
        p("Remote work", "TSIHeading2"),
        p("Agents work from secure home offices.", "TSIBulletList1"),
        p("Describe your reporting.", "TSIQuestionNumber"),
        table(["Report", "Frequency"], ["Inventory", "Monthly"]),
        p("SECTION 3 – COSTS", "Heading1"),
        p("Pricing is in Attachment G.", "TSIBodyText"),
      ),
    );
    expect(pieces.map((x) => x.question)).toEqual(["Location of offices.", "Describe your reporting."]);
    expect(pieces[0]).toMatchObject({ kind: "question", section: "SECTION 2 – GENERAL INFORMATION", ordinal: 1 });
    expect(pieces[0].answer).toContain("Fort Washington");
    expect(pieces[0].answer).toContain("Remote work");
    expect(pieces[0].answer).toContain("• Agents work from secure home offices.");
    expect(pieces[1].answer).toBe("Report | Frequency\nInventory | Monthly");
    // Text after a section break with no question belongs to no piece.
    expect(pieces.some((x) => x.answer.includes("Attachment G"))).toBe(false);
  });

  it("D-653: an eyebrow inside an answer stays in the answer; one outside an answer is skipped", async () => {
    const pieces = await parseProposalXml(
      doc(
        p("WHY TSI", "TSIEyebrowBlue"),
        p("SECTION 2 – GENERAL INFORMATION", "Heading1"),
        p("Location of offices.", "TSIQuestionAlpha"),
        p("Canadian offices", "TSIEyebrowBlue"),
        p("TSI has offices in three provinces.", "TSIBodyText"),
        p("Results", "DebtNextEyebrowLightBlue"),
      ),
    );
    expect(pieces.map((x) => x.answer)).toEqual(["Canadian offices\nTSI has offices in three provinces.\nResults"]);
    expect(pieces.some((x) => x.question.includes("WHY TSI") || x.answer.includes("WHY TSI"))).toBe(false);
  });

  it("reads a file with no question styles by its headings", async () => {
    const pieces = await parseProposalXml(doc(p("Executive Summary", "Heading1"), p("TSI resolves accounts."), p("Approach", "TSIHeading1"), p("Three phases."), p("Empty", "Heading2")));
    expect(pieces.map((x) => [x.kind, x.question, x.answer])).toEqual([
      ["section", "Executive Summary", "TSI resolves accounts."],
      ["section", "Approach", "Three phases."],
    ]);
  });

  it("D-623: a numbered item TSI answers on the next line is its own question (West Virginia DHF 5.2)", async () => {
    const pieces = await parseProposalXml(
      doc(
        p("5.2.1. Vendor shall code all claims.", "TSIQuestionNumber"),
        p("TSI Response. TSI codes every claim."),
        p("5.2.2. Utilizing encoder references to minimize coding errors."),
        p("TSI Response. TSI will use encoder tools and a 5% audit."),
        p("5.2.3. Vendor shall submit an audit report monthly."),
        p("TSI Response. TSI will provide a monthly report."),
        p("Steps 1.2 and 1.3 run each month."),
      ),
    );
    expect(pieces.map((x) => x.question)).toEqual(["5.2.1. Vendor shall code all claims.", "5.2.2. Utilizing encoder references to minimize coding errors.", "5.2.3. Vendor shall submit an audit report monthly."]);
    expect(pieces[1].answer).toBe("TSI Response. TSI will use encoder tools and a 5% audit.");
    expect(pieces[2].answer).toBe("TSI Response. TSI will provide a monthly report.\nSteps 1.2 and 1.3 run each month.");
    expect(pieces.map((x) => x.ordinal)).toEqual([1, 2, 3]);
  });

  it("D-623: a heading just before the next question heads it, not the answer before (Rhode Island HCA)", async () => {
    const pieces = await parseProposalXml(
      doc(
        p("Describe coding outcomes.", "TSIQuestionNumber"),
        p("Outcomes", "TSIHeading2"),
        p("Accuracy rose to 96.9%."),
        p("C. Data Security and Compliance", "TSIHeading1"),
        p("Explain the systems used for audit documentation.", "TSIQuestionNumber"),
        p("TSI uses secure EHR access."),
      ),
    );
    expect(pieces[0].answer).toBe("Outcomes\nAccuracy rose to 96.9%.");
    expect(pieces[1].answer).toBe("TSI uses secure EHR access.");
  });

  it("D-623: in a file with no question styles, a numbered item TSI answers is a question, and the section keeps its kind", async () => {
    const pieces = await parseProposalXml(
      doc(p("5.2 Scope", "Heading1"), p("TSI covers all claims."), p("5.2.2. Use encoder references."), p("TSI Response. We use them."), p("Staff", "Heading2"), p("Ten coders.")),
    );
    expect(pieces.map((x) => [x.kind, x.question])).toEqual([
      ["section", "5.2 Scope"],
      ["question", "5.2.2. Use encoder references."],
      ["section", "Staff"],
    ]);
  });

  it("drops a question with no answer", async () => {
    const pieces = await parseProposalXml(doc(p("Q1?", "TSIQuestionwithoutNumber"), p("Q2?", "TSIQuestionwithoutNumber"), p("Yes.")));
    expect(pieces.map((x) => x.question)).toEqual(["Q2?"]);
  });

  it("D-644: a lead-in and its lettered parts, or a question and its If yes, are one question (MetroHealth MVA)", async () => {
    const Q = "TSIQuestionwithoutNumber";
    const pieces = await parseProposalXml(
      doc(
        p("1.  The Vendor will provide at least two on-site staff. These staff will be responsible for the following duties, including but not limited to:", Q),
        p("a. Identifying motor vehicle accident victims (MVA) and MVA liability insurance carriers.", Q),
        p("b. Determining whether the MVA carrier has responsibility for payment.", Q),
        p("c. Assisting MVA victims with submission of related medical bills to the MVA carrier.", Q),
        p("TSI will identify MVA victims and applicable carriers.", "TSIBodyText"),
        p("Does your company create, store, view, maintain or transmit PHI or PII?", Q),
        p("If yes, or as otherwise requested by MetroHealth, you will be asked to complete MetroHealth's third party risk assessment.", Q),
        p("Yes. TSI handles PHI and PII.", "TSIBodyText"),
      ),
    );
    expect(pieces.map((x) => x.question.split("\n").length)).toEqual([4, 2]);
    expect(pieces[0].question).toMatch(/^1\. {2}The Vendor[\s\S]*\nc\. Assisting/);
    expect(pieces[0].answer).toBe("TSI will identify MVA victims and applicable carriers.");
    expect(pieces[1].question).toMatch(/PHI or PII\?\nIf yes/);
  });

  it("D-644: two whole questions are never joined; the one with no answer is dropped (Code MUST 4)", async () => {
    const Q = "TSIQuestionwithoutNumber";
    const pieces = await parseProposalXml(doc(p("9. Do attorneys pursue hospital interests?", Q), p("10. Do you join weekly calls?", Q), p("Yes, every week.")));
    expect(pieces.map((x) => [x.question, x.answer])).toEqual([["10. Do you join weekly calls?", "Yes, every week."]]);
  });

  it("D-644: a line that starts with i.e. is not a part", async () => {
    const Q = "TSIQuestionwithoutNumber";
    const pieces = await parseProposalXml(doc(p("9. Do attorneys pursue hospital interests?", Q), p("i.e. Do you join weekly calls?", Q), p("Yes, every week.")));
    expect(pieces.map((x) => x.question)).toEqual(["i.e. Do you join weekly calls?"]);
  });

  it("D-644: a line that starts with e.g. is not a part", async () => {
    const Q = "TSIQuestionwithoutNumber";
    const pieces = await parseProposalXml(doc(p("9. Do attorneys pursue hospital interests?", Q), p("e.g. Do you join weekly calls?", Q), p("Yes, every week.")));
    expect(pieces.map((x) => x.question)).toEqual(["e.g. Do you join weekly calls?"]);
  });

  it("D-644: lettered parts that each have an answer stay separate questions", async () => {
    const Q = "TSIQuestionwithoutNumber";
    const pieces = await parseProposalXml(doc(p("a. Provide itemized statements;", Q), p("TSI prepares them."), p("b. Provide monthly reports;", Q), p("TSI reports monthly.")));
    expect(pieces.map((x) => x.question)).toEqual(["a. Provide itemized statements;", "b. Provide monthly reports;"]);
  });
});

describe("where a file sits", () => {
  it("reads sector, buyer and brand from the path", () => {
    expect(bidOf("Healthcare 1/Healthcare 1/Denver Health/Final/TSI Response to Denver Health.docx")).toEqual({
      bid_key: "Healthcare 1/Denver Health",
      buyer: "Denver Health",
      sector: "Healthcare 1",
      entity: "TSI",
      line_of_business: "HCRCM",
    });
    expect(bidOf("TSI Canada/Government/City of Regina/Final/Response.docx")).toMatchObject({ bid_key: "TSI Canada/Government/City of Regina", buyer: "City of Regina", entity: "TSI_CANADA", line_of_business: "TSI_CANADA" });
    expect(bidOf("Healthcare 1/Defense Health Agency (DHA)/Final/VetVantage_DHA_RFI.docx")).toMatchObject({ entity: "VETVANTAGE", line_of_business: "VETVANTAGE" });
    expect(bidOf("Commercial/Barclays/Final/DebtNext Response for Barclays RFI.docx")).toMatchObject({ entity: "DEBTNEXT" });
    expect(bidOf("Government/Hillsborough County, FL/Final/Printer/TSI Response.docx")).toMatchObject({ buyer: "Hillsborough County, FL" });
    // No line of business unless the path says so.
    expect(bidOf("Utilities/Duke Energy/Final/TSI Response to Duke.docx").line_of_business).toBeNull();
  });

  it("takes TSI's responses and leaves pricing, forms and lock files out", () => {
    expect(isResponseFile("TSI Response to Bartlett Regional Hospital RFP No. 27-010.docx")).toBe(true);
    expect(isResponseFile("UAS Response to Maximus RFP - Final.docx")).toBe(true);
    expect(isResponseFile("~$I Response to Denver Health.docx")).toBe(false);
    expect(isResponseFile("Attachment G - Simplified Cost Breakdown 3_TSI Response.docx")).toBe(false);
    expect(isResponseFile("Attachment 4. Representations and Certifications.docx")).toBe(false);
  });
});
