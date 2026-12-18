/**
 * D-643: a sent bid with two approved answers in Library › From RFPs, older than seed-from-rfps.ts's bid so that one
 * still opens first. trust-at-add.spec.ts adds one approved as sent and one unreviewed.
 */
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { recordReceipt } from "@/lib/export/submission";

const db = openDb(process.env.DATABASE_PATH!);
const sent = new Date(Date.now() - 5 * 86_400_000).toISOString();
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Harbor County Courts Fines Collection", issuer_name: "Harbor County Courts", line_of_business: "ARM", lifecycle_state: "final_qa", submission_deadline: sent } as never)
  .returning()
  .get();
[
  ["How do you confirm a debtor's identity before a call?", "Each agent confirms two facts from the court's record before any detail of the fine is discussed."],
  ["How often do you send the court a list of payments?", "The court receives a list of every payment each week, with the case number and the amount."],
].forEach(([ask, words], ordinal) => {
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: ask, normalized_requirement: ask.toLowerCase(), category: "service" }).returning().get();
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: words, status: "approved", owner_approved_by: DEMO_ACTOR_ID, owner_approved_at: sent }).run();
});
const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: DEMO_ACTOR_ID, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [], submitted_at: sent });
if (!r.ok) throw new Error(r.error);
