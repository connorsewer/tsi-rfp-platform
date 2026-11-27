import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { buyerFiles, kindByName, pdfFieldCount } from "./forms";

/** A one-page PDF, with one text field when `field` is set. */
function pdf(field: boolean): Buffer {
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R ${field ? "/AcroForm << /Fields [4 0 R] >>" : ""} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${field ? "/Annots [4 0 R]" : ""} >>`,
    ...(field ? ["<< /Type /Annot /Subtype /Widget /FT /Tx /T (Vendor name) /Rect [100 700 300 720] /P 3 0 R >>"] : []),
  ];
  let s = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, "latin1");
}

describe("D-450 PR 1b: the buyer's files by kind", () => {
  it("tells a PDF a person can type in from a flat one, and an unreadable one from both", async () => {
    expect(await pdfFieldCount(new Uint8Array(pdf(true)))).toBe(1);
    expect(await pdfFieldCount(new Uint8Array(pdf(false)))).toBe(0);
    expect(await pdfFieldCount(new Uint8Array(Buffer.from("not a pdf")))).toBeNull();
  });

  it("knows Word and spreadsheets by name or type", () => {
    expect(kindByName("Attachment B.docx", null)).toBe("word");
    expect(kindByName("form", "application/msword")).toBe("word");
    expect(kindByName("Price Sheet.XLSX", null)).toBe("spreadsheet");
    expect(kindByName("RFP.pdf", null)).toBe("pdf");
    expect(kindByName("photo.png", "image/png")).toBe("other");
  });

  it("counts only the buyer's current files, and marks forms by the type a person set", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forms-"));
    const write = (name: string, bytes: Buffer) => {
      fs.writeFileSync(path.join(dir, name), bytes);
      return path.join(dir, name);
    };
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collection Agency Services", issuer_name: "Harbor College" }).returning().get();
    const file = (name: string, storage: string, extra: Partial<typeof S.package_items.$inferInsert> = {}) =>
      db
        .insert(S.package_items)
        .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, captured_by: "nikki.parker", storage_reference: storage, ...extra })
        .returning()
        .get();
    file("RFP.pdf", write("RFP.pdf", pdf(false)), { document_type: "solicitation" });
    file("Vendor Form.pdf", write("Vendor Form.pdf", pdf(true)), { document_type: "submission_form" });
    file("Questionnaire.docx", write("Questionnaire.docx", Buffer.from("PK")), { document_type: "questionnaire" });
    file("Gone.pdf", path.join(dir, "Gone.pdf"), { document_type: "attachment" });
    file("TSI 2023 response.pdf", write("TSI.pdf", pdf(false)), { document_type: "tsi_prior_response" });
    file("Old terms.pdf", write("Old.pdf", pdf(false)), { document_type: "terms", version_status: "reference" });
    const first = file("Price v1.xlsx", write("v1.xlsx", Buffer.from("PK")), { document_type: "pricing_form" });
    file("Price v2.xlsx", write("v2.xlsx", Buffer.from("PK")), { document_type: "pricing_form", supersedes_package_item_id: first.package_item_id });

    expect((await buyerFiles(db, rfp.rfp_id)).map((f) => [f.name, f.form, f.kind, f.fields])).toEqual([
      ["RFP.pdf", false, "flat_pdf", null],
      ["Vendor Form.pdf", true, "fillable_pdf", 1],
      ["Questionnaire.docx", true, "word", null],
      ["Gone.pdf", true, "missing", null],
      ["Price v2.xlsx", true, "spreadsheet", null],
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
