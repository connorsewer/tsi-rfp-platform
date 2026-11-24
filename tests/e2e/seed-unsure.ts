/**
 * Upload-to-draft P2: Start's unsure rows by Signet's guess. One RFP beside the others (never over them), with a file read
 * twice: rows the reads split on (the other read says instruction, or heading) and rows whose words name a duty. Two
 * rows ask for an answer ("Describe…", "Provide…"), so Signet is less sure of them. Nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { buyer_questions, package_items, requirement_reads, requirements, rfp_opportunities, source_references } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp_id = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Harbor Transit - Fare Collections (unsure rows)", issuer_name: "Harbor Transit", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 20 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get().rfp_id;
const name = "Harbor Transit RFP.pdf";
const file = db
  .insert(package_items)
  .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/pdf", captured_by: "nikki.parker", storage_reference: `data/packages/${rfp_id}/none/${name}`, document_type: "solicitation", version_status: "current", requirements_source: true })
  .returning()
  .get().package_item_id;
const rows: Array<[label: string, text: string, kind: "question" | "boilerplate", second: "instruction" | "heading"]> = [
  ["3.1", "Proposals must be delivered to the Procurement Office by 2:00 PM.", "question", "instruction"],
  ["3.2", "Each proposal shall be signed by an officer of the firm.", "question", "instruction"],
  ["3.4.2", "Describe the escalation process for disputed accounts.", "question", "instruction"],
  ["3.5", "Late proposals will not be opened.", "question", "instruction"],
  ["3.6.1", "Provide monthly reports in the format in Attachment F.", "question", "instruction"],
  ["3.7", "Proposals shall be bound on the left side.", "question", "instruction"],
  ["4", "Scope of Work", "question", "heading"],
  ["5", "Evaluation of Proposals", "question", "heading"],
  ["8.2", "The Contractor must keep records for seven years after final payment.", "boilerplate", "instruction"],
  ["8.3", "The Contractor must carry insurance for the term of the contract.", "boilerplate", "instruction"],
];
rows.forEach(([label, text, kind, second_read_kind], ordinal) => {
  const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file, locator_type: "page", locator_value: String(ordinal + 2), captured_by: "extract" }).returning().get().source_reference_id;
  db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind, mandatory_level: "mandatory", source_label: label, source_reference_ids: [ref], second_read_kind }).run();
});
db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "e2e-seed-unsure", passage_count: rows.length, accounted: rows.length, unaccounted_ids: [], furniture_ids: [], by_kind: {}, disagreements: rows.length, complete: true }).run();
// P2b: one question for the buyer drafted and not sent, so Start lists 11 things and shows the buyer card.
db.insert(buyer_questions).values({ rfp_id, question_text: "Is a performance bond required with the bid?", asked_by: "e2e" }).run();
// An answered question is not counted on Start; the buyer card says how many there are.
db.insert(buyer_questions)
  .values({ rfp_id, question_text: "May the price form be signed electronically?", asked_by: "e2e", status: "answered", answer_text: "Yes.", answered_by: "e2e", answered_at: new Date().toISOString() })
  .run();
