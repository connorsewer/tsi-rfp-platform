/**
 * D-524 (16 Nov): New Jersey as Nikki left it. The buyer's first RFP PDF was set to "Other background" before its v2 arrived,
 * and v2 came in as background too. The file's pencil sets v2 to "The RFP itself" and says it replaces the first PDF. The names
 * are the buyer's own, long enough to run past the dialog's width. Nothing is read; no file is on disk; nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { package_items, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Eastgate Gas - AR Collection Solution (new version)", issuer_name: "Eastgate Gas", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 9 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get();
for (const name of ["Request for Proposal (RFP) for Eastgate AR Collection Solution.pdf", "Request for Proposal (RFP) for Eastgate AR Collection Solution v2.pdf"]) {
  db.insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/pdf", captured_by: "nikki.parker", storage_reference: `data/packages/${rfp.rfp_id}/none/${name}`, document_type: "background", version_status: "reference", required_for_response: false })
    .run();
}
