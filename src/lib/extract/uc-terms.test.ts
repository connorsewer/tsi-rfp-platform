import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { rowWords } from "./row-words";
import { pdfReader } from "@/lib/ingest/passages/pdf";
import type { Passage, PassageRead } from "@/lib/ingest/passages/types";

/**
 * UC's Terms and Conditions of Purchase (public on procurement.ucop.edu), the UCLA RFP's terms file. Article 8.1 (a)
 * lists 21 FAR clauses, each with its own number, (i) to (xxi), carried over pages 6 and 7. Writers point to a clause
 * by that number (D-571), so the passages keep every number and a row read from them keeps each on its own line.
 */
const PDF = path.join(process.cwd(), "evals/extraction/uc-terms-2024/UC Terms and Conditions - 6.21.2024.pdf");

let read: PassageRead;
beforeAll(async () => {
  read = await pdfReader({ scans: false }).read(PDF);
}, 60_000);

const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx", "xxi"];

/** Article 8.1 (a) and its clauses, from the "(a) Commercial Transactions" passage to the one before "(b)". */
function commercial(): Passage[] {
  const body = read.passages.filter((p) => p.shape !== "furniture");
  const from = body.findIndex((p) => p.text.startsWith("(a) Commercial Transactions."));
  const to = body.findIndex((p, k) => k > from && p.label === "b");
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  return body.slice(from, to);
}

describe("UC's Terms and Conditions through the passage reader", () => {
  it("keeps the number in front of each FAR clause, over the page break", () => {
    const [lead, ...clauses] = commercial();
    expect(lead.label).toBe("a");
    expect(clauses.map((p) => p.label)).toEqual(ROMAN);
    expect(clauses.map((p) => p.text.slice(0, p.body_start).trim())).toEqual(ROMAN.map((n) => `(${n})`));
    expect(clauses[0].text).toBe("(i) FAR 52.203-13, Contractor Code of Business Ethics and Conduct;");
    expect(clauses.at(-1)!.page).toBe(7);
  });

  it("reads the clause as one row with each numbered clause on its own line", () => {
    const lines = rowWords(commercial()).split("\n");
    expect(lines[0]).toBe("Commercial Transactions. For commercial transactions involving funds on a federal contract (federal awards governed by the FAR), the following provisions apply, as applicable:");
    expect(lines.slice(1).map((l) => /^\(([ivx]+)\) FAR 52\.\d{3}-\d+, /.exec(l)?.[1])).toEqual(ROMAN);
    expect(lines[2]).toBe("(ii) FAR 52.203-17, Contractor Employee Whistleblower Rights and Requirement to Inform Employees of Whistleblower Rights;");
  });
});
