/**
 * D-627: one sent bid with two approved answers waiting in Library › From RFPs, so from-rfps.spec.ts can open the page
 * with no bid named and decide them all. Its receipt is recorded through the app's own writer; nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { recordReceipt } from "@/lib/export/submission";

const db = openDb(process.env.DATABASE_PATH!);
const sent = new Date(Date.now() - 2 * 86_400_000).toISOString();
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Brookfield Library District Overdue Fines Recovery", issuer_name: "Brookfield Library District", line_of_business: "ARM", lifecycle_state: "final_qa", submission_deadline: sent } as never)
  .returning()
  .get();
[
  ["Describe how you contact a patron about an overdue fine.", "A letter goes out first, then a call within ten days, as the library's policy sets."],
  ["How do you report fines collected?", "The library receives a monthly report of each fine collected, with the patron's account number."],
].forEach(([ask, words], ordinal) => {
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: ask, normalized_requirement: ask.toLowerCase(), category: "service" }).returning().get();
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: words, status: "approved", owner_approved_by: DEMO_ACTOR_ID, owner_approved_at: sent }).run();
});
const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: DEMO_ACTOR_ID, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [], submitted_at: sent });
if (!r.ok) throw new Error(r.error);
