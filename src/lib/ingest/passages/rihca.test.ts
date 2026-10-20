import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { pdfReader } from "./pdf";
import type { PassageRead } from "./types";

/**
 * RIHCA's RFP (RIHCA-RHTP-RFP-002, public on rihca.org), printed with "Microsoft: Print To PDF". That printer
 * renames every font "CIDFont+F5" and sets no bold flag, so only the embedded font file says the headings are
 * bold (D-260). Without it, each numbered heading joined the paragraph under it.
 */
const PDF = path.join(process.cwd(), "evals/extraction/rihca-rhtp-002/RIHCA-RHTP_Coding-Consultant-Services_Request-for-Proposals_16OCT26_FINAL.pdf");

let read: PassageRead;
beforeAll(async () => {
  read = await pdfReader({ scans: false }).read(PDF);
}, 60_000);

const body = () => read.passages.filter((p) => p.shape !== "furniture");
const after = (text: string) => {
  const ps = body();
  const k = ps.findIndex((p) => p.text === text);
  return k >= 0 ? ps[k + 1] : undefined;
};

describe("RIHCA's RFP through the passage reader", () => {
  it("puts every character of every page in a passage", () => {
    expect(read.page_count).toBe(5);
    expect(read.passages.reduce((n, p) => n + p.chars, 0)).toBe(read.source_chars);
  });

  it("cuts each bold numbered heading off the paragraph under it, with the buyer's number", () => {
    const headings = body().filter((p) => p.shape === "heading" && p.label);
    expect(headings.map((p) => [p.label, p.text])).toEqual([
      ["1", "1. Purpose"],
      ["2", "2. Scope of Services"],
      ["3", "3. Term of Engagement"],
      ["4", "4. Vendor Qualifications"],
      ["5", "5. Proposal Requirements"],
      ["A", "A. Organizational Overview"],
      ["B", "B. Qualifications and Expertise"],
      ["C", "C. Data Security and Compliance"],
      ["D", "D. References"],
      ["E", "E. Additional Information"],
      ["6", "6. Evaluation Criteria"],
      ["7", "7. Vendor Selection and Engagement"],
      ["8", "8. Reservation of Rights"],
      ["9", "9. Submission Instructions"],
    ]);
    expect(headings.every((p) => p.style.bold)).toBe(true);
    expect(body().find((p) => p.text === "About RIHCA")?.shape).toBe("heading");
  });

  it("keeps the line under a heading, and a subheading's first bullet, as passages of their own", () => {
    expect(after("1. Purpose")?.text).toMatch(/^Rhode Island’s CHCs have been building/);
    expect(after("5. Proposal Requirements")?.text).toBe("Interested vendors must submit the following:");
    const first = after("A. Organizational Overview");
    expect(first?.shape).toBe("list_item");
    expect(first?.text).toMatch(/Description of the organization, including mission/);
  });

  it("reads Calibri's ti and tf ligatures back as letters", () => {
    const all = body().map((p) => p.text).join("\n");
    expect(all).not.toMatch(/[ƟƞƩ]/);
    expect(all).toContain("Clinical documentation improvement");
    expect(all).toContain("Support of EHR platforms");
  });
});
