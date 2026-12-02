/**
 * D-451: an RFP at drafting whose questions came from a buyer's spreadsheet with X columns (YES (PARTIAL), YES (FULLY), NO
 * and ADDITIONAL COST), so the Draft row shows its segmented marks and Export's check list counts the rows with no mark. The UI fixture has none, so this adds one RFP beside
 * the others (never over them). The cells live in `answer_slot.marks`; there is no file behind them. Nothing calls a model.
 */
import fs from "node:fs";
import path from "node:path";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Northfield Gas - Collections Services (spreadsheet)", issuer_name: "Northfield Gas", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 12 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get();
// The buyer's workbook: Export counts it as a questionnaire and offers its download only while a file is on disk (D-431).
// The bytes are a stand-in beside the run's database, so the row shows; no spec presses it, so nothing is filled.
const name = "Appendix 1 Requirements.xlsx";
const stored = path.join(path.dirname(path.resolve(process.env.DATABASE_PATH!)), `seed-marks-${name}`);
fs.writeFileSync(stored, "stand-in");
db.insert(package_items)
  .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", captured_by: "nikki.parker", storage_reference: stored, document_type: "questionnaire" })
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
db.insert(requirements)
  .values({
    rfp_id: listRfp.rfp_id,
    ordinal: 0,
    source_label: "0.03",
    requirement_text: "Describe how you keep the data of patients safe.",
    normalized_requirement: "describe how you keep the data of patients safe.",
    category: "general",
    kind: "question",
    mandatory_level: "mandatory",
    source_reference_ids: [],
    answer_slot: { sheet: "Vendor Answers", cell: "D9", marks: { fully: "C9", partial: "C9", no: "C9", one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } } },
  })
  .run();
