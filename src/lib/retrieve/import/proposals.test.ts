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

  it("reads a file with no question styles by its headings", async () => {
    const pieces = await parseProposalXml(doc(p("Executive Summary", "Heading1"), p("TSI resolves accounts."), p("Approach", "TSIHeading1"), p("Three phases."), p("Empty", "Heading2")));
    expect(pieces.map((x) => [x.kind, x.question, x.answer])).toEqual([
      ["section", "Executive Summary", "TSI resolves accounts."],
      ["section", "Approach", "Three phases."],
    ]);
  });

  it("drops a question with no answer", async () => {
    const pieces = await parseProposalXml(doc(p("Q1?", "TSIQuestionwithoutNumber"), p("Q2?", "TSIQuestionwithoutNumber"), p("Yes.")));
    expect(pieces.map((x) => x.question)).toEqual(["Q2?"]);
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
