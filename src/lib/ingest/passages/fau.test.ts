import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { pdfReader } from "./pdf";
import type { PassageRead } from "./types";

/**
 * Nikki's FAU ITN (2027-ITN-0008-AK, a Bonfire export, 13 Oct) through the app's own passage
 * reader. The yardstick for pages 4 to 6 is PyMuPDF4LLM's reading of the same file, made offline
 * (AGPL: it is never in the app or the image; only its output is kept here). Words are compared
 * with all whitespace removed, so the check is exact on every character the buyer printed.
 */
const DIR = path.join(process.cwd(), "evals/passages/fau-itn-0008");
const PDF = path.join(DIR, "FAU 2027-ITN-0008-AK.pdf");

const squash = (s: string) => s.replace(/\s+/g, "");

/** The yardstick's numbered items: "N. **TITLE:** words", with Nikki's markup marks (strike, underline) taken out. */
function yardstick(): Map<string, string> {
  const md = fs.readFileSync(path.join(DIR, "pymupdf4llm-pages-4-and-6.md"), "utf8");
  const items = new Map<string, string>();
  for (const para of md.split(/\n\s*\n/)) {
    const m = /^(\d{1,2})\. \*\*/.exec(para.trim());
    if (!m) continue;
    items.set(m[1], para.replace(/~~|<\/?u>|\*\*|_/g, "").trim());
  }
  return items;
}

let read: PassageRead;
beforeAll(async () => {
  read = await pdfReader().read(PDF);
}, 60_000);

describe("FAU ITN through the passage reader", () => {
  it("puts every character of every page in a passage", () => {
    expect(read.page_count).toBe(14);
    expect(read.pages_read).toBe(14);
    expect(read.capped).toBe(false);
    expect(read.passages.reduce((n, p) => n + p.chars, 0)).toBe(read.source_chars);
  });

  it("reads every numbered ITN condition whole, with the buyer's number and its bold title, word for word against the yardstick", () => {
    const ys = yardstick();
    // The yardstick holds 1 to 16 and 32 (pages 4 and 6).
    expect([...ys.keys()]).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "32"]);
    const conditions = read.passages.filter((p) => p.shape === "list_item" && p.page! >= 4 && p.page! <= 6 && /^\d+$/.test(p.label ?? "") && p.style.lead);
    for (const [n, words] of ys) {
      const p = conditions.find((c) => c.label === n);
      expect(p, `condition ${n}`).toBeDefined();
      expect(squash(p!.text), `condition ${n}`).toBe(squash(words));
    }
    // And the ones on page 5 the yardstick file doesn't cover: 17 to 30 (the PDF numbers 19 then 21 and 30 then 32, checked with pdftotext).
    const labels = conditions.map((c) => Number(c.label));
    expect(labels).toEqual([...Array.from({ length: 19 }, (_, k) => k + 1), ...Array.from({ length: 10 }, (_, k) => k + 21), 32]);
    expect(conditions.find((c) => c.label === "25")!.style.lead).toBe("WAGE, HOUR AND LEGISLATIVE CHANGES:");
    expect(conditions.find((c) => c.label === "27")!.text).toMatch(/^27\. USE OF THE FAU LOGO AND OTHER SYMBOLS AND PRODUCTS: Use of FAU’s name/);
  });

  it("keeps the lettered sub-items under 19 and 30 as their own items, across the page break", () => {
    const lettered = read.passages.filter((p) => p.shape === "list_item" && /^[A-H]$/.test(p.label ?? "")).map((p) => `${p.page}:${p.label}`);
    expect(lettered).toEqual(["5:A", "5:B", "5:C", "5:D", "5:A", "5:B", "6:C", "6:D", "6:E", "6:F", "6:G", "6:H"]);
  });

  it("reads each questionnaire row with its number: the Yes/No acknowledgements, the uploads and the pricing", () => {
    const rows = new Map(read.passages.filter((p) => /^\d\.\d\.\d$/.test(p.label ?? "")).map((p) => [p.label, p.text]));
    expect([...rows.keys()]).toEqual(["1.1.1", "1.2.1", "1.2.2", "1.3.1", "1.4.1", "2.1.1", "2.1.2", "2.2.1", "2.2.2", "2.2.3", "2.2.4", "3.1.1"]);
    expect(rows.get("1.1.1")).toBe("1.1.1 Vendor Acknowledges ITN Conditions [Required] [Single Choice]");
    expect(rows.get("1.3.1")).toBe("1.3.1 Vendor Acknowledges ITN Evaluation Selection Process [Required] [Single Choice]");
    expect(rows.get("1.2.2")).toMatch(/^1\.2\.2 If your company has proposed objections, .* before signing and uploading the document\. \[Optional\] \[PDF\]$/);
    expect(rows.get("2.2.4")).toMatch(/^2\.2\.4 Upload a copy of your Cyber Liability insurance \$5,000,000\./);
  });

  it("reads headings with their numbers and every scope-of-work bullet as its own item", () => {
    const headings = read.passages.filter((p) => p.shape === "heading" && p.label).map((p) => p.label);
    expect(headings).toEqual(expect.arrayContaining(["1", "1.1", "1.2", "1.3", "1.4", "2", "2.1", "2.2", "3", "3.1", "2.6", "3.4", "8"]));
    const bullets = read.passages.filter((p) => p.style.bullet && p.page! >= 12).map((p) => p.text);
    expect(bullets).toContain("• Execute a Business Associate Agreement (BAA).");
    expect(bullets).toContain("• Percentage of net collections: 95% of allowable reimbursement after contractual adjustments.");
    expect(bullets.find((b) => b.startsWith("• The contractor must submit completed credentialing"))).toMatch(/from FAU College of Medicine\.$/);
  });

  it("marks the page numbers as furniture", () => {
    expect(read.passages.filter((p) => p.shape === "furniture").map((p) => p.text)).toEqual(Array.from({ length: 14 }, (_, k) => String(k + 1)));
  });
});
