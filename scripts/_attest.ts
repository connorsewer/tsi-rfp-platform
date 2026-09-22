process.loadEnvFile?.(".env");
import { like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { attestPackage } from "@/lib/ingest/portal-checklist";
const db = openDb();
const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get()!;
const on = { downloadable_files_checked: true, questionnaire_sections_checked: true, upload_sections_checked: true, q_and_a_checked: true, addenda_checked: true, submission_instructions_checked: true, non_downloadable_content_captured: true, hidden_tabs_or_sections_checked: true, character_limits_checked: true, package_complete: true };
attestPackage(db, rfp.rfp_id, on, "nikki.parker", { correlation_id: `rehearsal-2-attest-${Date.now()}` }).then((r) => console.log("ATTEST", JSON.stringify(r)));
