/**
 * D-590 shots only (not part of the app): after the UI fixture, one invented bid whose questions come from two
 * files, a main document and a spreadsheet, so Draft › Document's File menu is shot with a choice to make. The
 * spreadsheet's questions come after the main document's, under its last heading, as a real read places them.
 * Run it with `FIXTURE_SEED_EXTRA=scripts/seed-document-file-shots.ts scripts/fixture-server.sh <port> <db>`.
 * Nothing calls a model. Every name here is invented.
 */
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

const db = openDb(process.env.DATABASE_PATH!);
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Harbor County Health RFP 25-07 Patient Billing Recovery", issuer_name: "Harbor County Health", line_of_business: "ARM", lifecycle_state: "drafting", submission_deadline: inDays(16) } as never)
  .returning()
  .get();
const file = (name: string) =>
  db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: DEMO_ACTOR_ID, storage_reference: `unused/${name}`, document_type: "solicitation" }).returning().get().package_item_id;
const main = file("Harbor County Health RFP 25-07.docx");
const sheet = file("Attachment C Vendor Questionnaire.xlsx");

type Row = { text: string; kind?: "question" | "heading"; level?: number; label?: string; from: string; answer?: string };
const rows: Row[] = [
  { text: "Company Background", kind: "heading", level: 1, label: "3.1", from: main },
  { text: "Describe your firm and how long it has served hospitals.", label: "3.1.1", from: main, answer: "TSI has recovered patient balances for hospitals and health systems for more than fifty years. Our healthcare team works only with providers, under one compliance program." },
  { text: "List three hospital clients of similar size.", label: "3.1.2", from: main },
  { text: "Approach", kind: "heading", level: 1, label: "3.2", from: main },
  { text: "Patient Experience", kind: "heading", level: 2, label: "3.2.1", from: main },
  { text: "Describe how your staff speak with patients about a balance.", label: "a.", from: main, answer: "Every call opens with the patient's options, not the amount. Staff offer a payment plan before any other step, and a patient can ask for a supervisor at any time." },
  { text: "Describe how a patient disputes a balance.", label: "b.", from: main },
  { text: "Reporting", kind: "heading", level: 2, label: "3.2.2", from: main },
  { text: "Describe the reports the hospital receives each month.", label: "a.", from: main, answer: "The hospital receives a monthly report of placements, payments, returns and complaints, with a summary page for the revenue cycle team." },
  { text: "Do you report placements and payments each day?", label: "C-1", from: sheet, answer: "Yes. A daily file lists each placement, payment and return." },
  { text: "Do you offer the hospital a client portal?", label: "C-2", from: sheet },
  { text: "Do you hold a current SOC 2 Type II report?", label: "C-3", from: sheet, answer: "Yes. TSI completes a SOC 2 Type II audit each year." },
  { text: "Do you call patients outside 8 AM to 9 PM local time?", label: "C-4", from: sheet },
];

rows.forEach((r, ordinal) => {
  const passage_id = `${r.from}-p${ordinal}`;
  db.insert(document_passages).values({ passage_id, package_item_id: r.from, rfp_id: rfp.rfp_id, ordinal, shape: "paragraph", text: r.text, label: r.label ?? null, page: 1, locator: "page 1", anchor: [], style: {}, char_count: r.text.length }).run();
  const req = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: r.text, normalized_requirement: r.text.toLowerCase(), category: "service", kind: r.kind ?? "question", heading_level: r.level ?? null, source_label: r.label ?? null, passage_ids: [passage_id] })
    .returning()
    .get();
  if (r.answer) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: r.answer, status: "drafted" }).run();
});
console.log(`Two-file bid seeded: /rfps/${rfp.rfp_id}/drafting/document`);
