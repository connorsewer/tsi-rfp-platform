import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { openDb, type Db } from "@/lib/domain/db";
import { people, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { exceptionRows, exceptionsWorkbook } from "./contract-exceptions";

const TERMS = "Proponent accepts the terms identified in Schedule A of Appendix C – Form of Agreement, without material changes.";
const INDEMNITY = "The Contractor shall indemnify and hold harmless SGI from all claims.";
const CYBER = "Cyber Liability Insurance: Minimum $5,000,000 coverage for network security incidents.";
const LONG = `TSI takes exception to section 14 and proposes mutual indemnification capped at the fees paid in the prior twelve months. ${"TSI will work with SGI's counsel on wording. ".repeat(6)}`;

function bid(db: Db, name: string, qs: Array<{ text: string; category: string; answer?: string; status?: "approved" | "drafted" }>) {
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26", submission_deadline: name.includes("2023") ? "2023-06-01T20:00:00.000Z" : "2026-10-22T20:00:00.000Z" }).returning().get();
  qs.forEach((q, i) => {
    const r = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: q.text, normalized_requirement: q.text, category: q.category, source_label: `1.0${i + 1}` }).returning().get();
    if (q.answer) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: q.answer, status: q.status ?? "approved", owner_approved_by: "p1", owner_approved_at: "2023-05-20T00:00:00.000Z" }).run();
  });
  return rfp.rfp_id;
}

function seed() {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: "p1", name: "Nikki Parker" }).run();
  bid(db, "SGI 2023", [
    { text: TERMS, category: "contractual", answer: "TSI accepts the Form of Agreement." },
    { text: INDEMNITY, category: "legal", answer: LONG },
  ]);
  const now = bid(db, "SGI 2026", [
    { text: TERMS, category: "contractual", answer: "TSI requests to negotiate section 9 before signing. [11111111-1111-4111-8111-111111111111]", status: "drafted" },
    { text: INDEMNITY, category: "legal" },
    { text: CYBER, category: "insurance" },
  ]);
  return { db, now };
}

describe("contract exceptions table, prepared (D-121)", () => {
  it("proposes this response's own answer first, else TSI's last position in full, else leaves it to legal", () => {
    const { db, now } = seed();
    const rows = exceptionRows(db, now);
    expect(rows.map((r) => [r.ref, r.term, r.proposed])).toEqual([
      ["1.01", "Form of agreement", "exception"],
      ["1.02", "Indemnity", "exception"],
      ["1.03", "Cyber insurance", null],
    ]);
    expect(rows[0]).toMatchObject({ position: "TSI requests to negotiate section 9 before signing.", basis: "This response, not approved yet" });
    expect(rows[1].position).toBe(LONG.trim());
    expect(rows[1].basis).toMatch(/^As on .*2023.* 1\.02, approved by Nikki Parker; an exception once in 1$/);
    expect(rows[2].basis).toBe("TSI has not taken a position on this term before");
  });

  it("downloads with the decision columns empty for legal", async () => {
    const { db, now } = seed();
    const { buffer, name } = await exceptionsWorkbook(db, now);
    expect(name).toMatch(/Contract exceptions\.xlsx$/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Contract exceptions")!;
    expect(ws.getRow(1).values).toContain("Legal decision");
    expect(ws.getRow(2).getCell(4).value).toBe("Exception (proposed)");
    expect(ws.getRow(4).getCell(4).value).toBe("Legal to decide");
    expect(ws.getRow(2).getCell(7).value).toBeNull();
  });
});
