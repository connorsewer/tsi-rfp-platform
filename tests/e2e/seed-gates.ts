/**
 * Upload-to-draft P2b-2: Start's gates card. One RFP beside the others (never over them) with 20 gates Signet suggested as
 * met and 2 for a person, as Maryland's read had. Harbor Transit (seed-unsure.ts) has no gate, so its card stays hidden, as
 * PECO's. Nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp_id = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Bayside Water - Meter Reading (gates)", issuer_name: "Bayside Water", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 20 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get().rfp_id;
const rows: Array<[label: string, text: string, suggested: boolean]> = [
  ...Array.from({ length: 20 }, (_, i) => [`2.${i + 1}`, `The Contractor shall hold license ${i + 1} required by the State for meter reading.`, true] as [string, string, boolean]),
  ["6.1", "The Contractor shall be bonded in the amount of $2,000,000 for the term of the contract.", false],
  ["6.2", "The Contractor shall have read meters for a utility of more than 500,000 accounts in the last five years.", false],
];
rows.forEach(([label, text, suggested], ordinal) => {
  const requirement_id = db
    .insert(requirements)
    .values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", mandatory_level: "mandatory", source_label: label, source_reference_ids: [] })
    .returning()
    .get().requirement_id;
  db.insert(requirement_gates)
    .values({ rfp_id, requirement_id, gate_category: suggested ? "license" : "financial", system_classification: suggested ? "pass_candidate" : "conditional_candidate", system_rationale: suggested ? "The registry has this license." : "A person checks the amount.", confidence: suggested ? 0.9 : 0.5 })
    .run();
});
