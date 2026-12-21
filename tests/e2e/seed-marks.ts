/**
 * D-451: an RFP at drafting whose questions came from a buyer's spreadsheet with X columns (YES (PARTIAL), YES (FULLY), NO
 * and ADDITIONAL COST), so the Draft row shows its segmented marks and Export's check list counts the rows with no mark. The UI fixture has none, so this adds one RFP beside
 * the others (never over them). The cells live in `answer_slot.marks`; there is no file behind them. Nothing calls a model.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import path from "node:path";
import { openDb } from "@/lib/domain/db";
import { document_imports, package_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { markHash } from "@/lib/write/suggested-mark";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Northfield Gas - Collections Services (spreadsheet)", issuer_name: "Northfield Gas", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 12 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get();
// The buyer's workbook: Export counts it as a questionnaire and offers its download only while a file is on disk (D-431).
// The bytes are a stand-in beside the run's database, so the row shows; no spec presses it, so nothing is filled.
const name = "Appendix 1 Requirements.xlsx";
const seeder = "nikki.parker";
const stored = path.join(path.dirname(path.resolve(process.env.DATABASE_PATH!)), `seed-marks-${name}`);
fs.writeFileSync(stored, "stand-in");
db.insert(package_items)
  .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", captured_by: seeder, storage_reference: stored, document_type: "questionnaire" })
  .run();
const rows = [
  { label: "B-12", text: "Describe your process for skip tracing accounts where the customer's address is no longer valid.", row: 16 },
  { label: "B-13", text: "Describe how you report collections results to the utility each month.", row: 17 },
];
rows.forEach((r, i) => {
  db.insert(requirements)
    .values({
      rfp_id: rfp.rfp_id,
      ordinal: i,
      source_label: r.label,
      requirement_text: r.text,
      normalized_requirement: r.text.toLowerCase(),
      category: "general",
      kind: "question",
      mandatory_level: "mandatory",
      source_reference_ids: [],
      answer_slot: { sheet: "Business Requirements", cell: `G${r.row}`, marks: { partial: `C${r.row}`, fully: `D${r.row}`, no: `E${r.row}`, cost: `F${r.row}`, cost_label: "ADDITIONAL COST" } },
    })
    .run();
});

// D-593: a buyer whose mark is one cell with a dropdown list (Fully / Partially / Non-Compliant), on an RFP of its own so
// the counts above stay as they are.
const listRfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Westbrook Health - Vendor Questions (spreadsheet)", issuer_name: "Westbrook Health", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 16 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get();
const listRows = [
  { label: "0.03", text: "Describe how you keep the data of patients safe.", row: 9 },
  { label: "0.04", text: "Describe how you train new staff on privacy.", row: 10 },
  { label: "0.05", text: "Describe how you report a breach to the hospital.", row: 11 },
].map((r, i) =>
  db
    .insert(requirements)
    .values({
      rfp_id: listRfp.rfp_id,
      ordinal: i,
      source_label: r.label,
      requirement_text: r.text,
      normalized_requirement: r.text.toLowerCase(),
      category: "general",
      kind: "question",
      mandatory_level: "mandatory",
      source_reference_ids: [],
      answer_slot: { sheet: "Vendor Answers", cell: `D${r.row}`, marks: { fully: `C${r.row}`, partial: `C${r.row}`, no: `C${r.row}`, one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } } },
    })
    .returning()
    .get(),
);
// The buyer's workbook for Westbrook too, so Export counts its rows with no mark and Signet's suggestions for them.
db.insert(package_items)
  .values({ rfp_id: listRfp.rfp_id, source_type: "manual_upload", original_filename: "Vendor Questions.xlsx", normalized_display_name: "Vendor Questions.xlsx", mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", captured_by: seeder, storage_reference: stored, document_type: "questionnaire" })
  .run();
// D-593 PR C: 0.06 has an answer and Signet's suggested mark for it, which waits for a person's Use this.
const LIST_MARKS = { fully: "C12", partial: "C12", no: "C12", one_cell: true as const, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } };
const backups = db
  .insert(requirements)
  .values({ rfp_id: listRfp.rfp_id, ordinal: 3, source_label: "0.06", requirement_text: "Describe how you back up patient records.", normalized_requirement: "describe how you back up patient records.", category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [], answer_slot: { sheet: "Vendor Answers", cell: "D12", marks: LIST_MARKS } })
  .returning()
  .get();
const backupAnswer = "Records are copied each night to a second data center. A partner keeps the offsite copies, so restores from them take up to two days.";
db.insert(response_items).values({ rfp_id: listRfp.rfp_id, requirement_id: backups.requirement_id, response_text: backupAnswer, status: "drafted" }).run();
db.update(requirements)
  .set({ sheet_mark_suggested: { mark: "partial", reason: "A partner keeps the offsite copies, and restores take up to two days.", quote: "A partner keeps the offsite copies", hash: markHash(backupAnswer, LIST_MARKS), ai_run_id: "seed-run", at: new Date().toISOString() } })
  .where(eq(requirements.requirement_id, backups.requirement_id))
  .run();
// 0.07 has an answer and no suggestion yet, so Draft offers Suggest a mark and Export offers Suggest marks for 1 row.
const audit = db
  .insert(requirements)
  .values({ rfp_id: listRfp.rfp_id, ordinal: 4, source_label: "0.07", requirement_text: "Describe how you audit access to patient records.", normalized_requirement: "describe how you audit access to patient records.", category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [], answer_slot: { sheet: "Vendor Answers", cell: "D13", marks: { ...LIST_MARKS, fully: "C13", partial: "C13", no: "C13" } } })
  .returning()
  .get();
db.insert(response_items).values({ rfp_id: listRfp.rfp_id, requirement_id: audit.requirement_id, response_text: "Every access to a patient record is logged, and the security team reviews the logs each week.", status: "drafted" }).run();
// A working copy brought back with the codes of 0.04 and 0.05 chosen in Excel (D-593 PR B): its page offers each one.
db.insert(document_imports)
  .values({
    rfp_id: listRfp.rfp_id,
    file_name: "WORKING COPY - Vendor Questions.xlsx",
    file_path: "data/uploads/stand-in.xlsx",
    checksum: "stand-in",
    uploaded_by: seeder,
    uploaded_at: new Date().toISOString(),
    kind: "excel",
    summary: {
      found: 3,
      unchanged: 3,
      changed: 0,
      unknown: 0,
      excel: {
        cleared: 0, not_text: 0, unmatched: 0, outside: 0, short_disagrees: 0, comments: 0, brought_before: 0,
        items: [],
        marks: [
          { requirement_id: listRows[1].requirement_id, sheet: "Vendor Answers", cell: "C10", mark: "fully", base: null, now: null },
          { requirement_id: listRows[2].requirement_id, sheet: "Vendor Answers", cell: "C11", mark: "partial", base: null, now: null },
        ],
      },
    },
  })
  .run();
