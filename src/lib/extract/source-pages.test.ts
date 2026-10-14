import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, package_items, requirement_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { sourcePages, storedPdf } from "./source-pages";

const made: string[] = [];
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup() {
  const db = openDb(":memory:");
  const rfp = (name: string) => db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "FAU", lifecycle_state: "package_ready" }).returning().get().rfp_id;
  return { db, rfp_id: rfp("FAU"), other: rfp("Other") };
}

function addFile(db: Db, rfp_id: string, name: string, storage_reference: string, mime_type = "application/pdf") {
  return db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type, captured_by: "nikki.parker", storage_reference }).returning().get().package_item_id;
}

describe("the RFP's pages beside the list (D-196)", () => {
  it("marks each passage with what it became, from the rows as people left them", () => {
    const { db, rfp_id } = setup();
    const file = addFile(db, rfp_id, "A.pdf", "unused/A.pdf");
    const passage = (i: number, text: string, shape: "heading" | "list_item" | "furniture") =>
      db.insert(document_passages).values({ passage_id: `p${i}`, package_item_id: file, rfp_id, ordinal: i, shape, text, label: null, page: 4, locator: "page 4", anchor: [{ page: 4, runs: [[0, 1]], box: [72, 600 - i * 20, 540, 615 - i * 20] }], style: {}, char_count: text.length }).run();
    passage(0, "1. Prerequisites", "heading");
    passage(1, "Describe your approach.", "list_item");
    passage(2, "Conflicts of interest.", "list_item");
    passage(3, "Page 4 of 14", "furniture");
    passage(4, "Not read.", "list_item");
    const row = (i: number, kind: string, second_read_kind: string | null) =>
      db.insert(requirements).values({ rfp_id, ordinal: i, requirement_text: "x", normalized_requirement: "x", category: "experience", kind, source_reference_ids: [], passage_ids: [`p${i}`], second_read_kind } as typeof requirements.$inferInsert).run();
    row(0, "heading", null);
    row(1, "question", null);
    row(2, "question", "instruction");
    db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 5, accounted: 4, unaccounted_ids: ["p4"], complete: false }).run();

    const src = sourcePages(db, rfp_id, file)!;
    expect(src).toMatchObject({ shape: "pdf", pages: 4, name: "A.pdf" });
    expect(src.passages.map((p) => p.mark)).toEqual(["heading", "question", "confirm", "unlisted", "unread"]);
    expect(src.passages[1]).toMatchObject({ where: "page 4", text: null, boxes: [[4, 72, 580, 540, 595]] });
    expect(src.passages[3].row).toBeNull();
  });

  it("serves only this RFP's own PDFs, from where the package keeps them", () => {
    const { db, rfp_id, other } = setup();
    const dir = path.resolve("data", "packages", rfp_id);
    made.push(dir);
    fs.mkdirSync(path.join(dir, "f"), { recursive: true });
    const inside = path.join("data", "packages", rfp_id, "f", "A.pdf");
    fs.writeFileSync(inside, "%PDF-1.7\n");
    const pdf = addFile(db, rfp_id, "A.pdf", inside);
    expect(storedPdf(db, rfp_id, pdf)?.bytes.toString()).toBe("%PDF-1.7\n");
    // Another RFP's id doesn't reach it, and nothing outside the package's folder is read.
    expect(storedPdf(db, other, pdf)).toBeNull();
    expect(storedPdf(db, rfp_id, addFile(db, rfp_id, "B.pdf", "package.json"))).toBeNull();
    expect(storedPdf(db, rfp_id, addFile(db, rfp_id, "C.pdf", path.join("data", "packages", rfp_id, "..", other, "C.pdf")))).toBeNull();
    // A Word file has no pages to draw.
    expect(storedPdf(db, rfp_id, addFile(db, rfp_id, "D.docx", inside, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"))).toBeNull();
  });
});
