/**
 * D-581 shots only (not part of the app): after the UI fixture, one invented bid that went out, with two approved
 * answers and its receipt recorded through the app's own writer, so Library › From RFPs and the Library keeping
 * journey are shot with answers waiting (D-566: a bid's answers join only once its receipt is recorded). The UI
 * fixture and Ask's fixture stay as they are. Run it with `FIXTURE_SEED_EXTRA=scripts/seed-sent-bid-shots.ts
 * scripts/fixture-server.sh <port> <db>`. Nothing calls a model. Every name here is invented.
 */
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { recordReceipt } from "@/lib/export/submission";
import { libraryInbox } from "@/lib/library/inbox";

const db = openDb(process.env.DATABASE_PATH!);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Lakeview Water District RFP 24-11 Billing Recovery", issuer_name: "Lakeview Water District", line_of_business: "ARM", lifecycle_state: "final_qa", submission_deadline: daysAgo(31) } as never)
  .returning()
  .get();

const answers = [
  {
    ask: "Describe your schedule for keeping and destroying account records.",
    words: "Account records are kept for seven years after an account closes, then destroyed under a signed log. Paper is shredded on site; electronic copies are wiped to a recognized standard, and the log is kept for audit.",
  },
  {
    ask: "How do you train collectors to handle complaints?",
    words: "Every collector completes complaint training before the first call and again each year. Supervisors review recorded calls each week, and a complaint is answered in writing within five business days.",
  },
];
const ids = answers.map((a, ordinal) => {
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: a.ask, normalized_requirement: a.ask.toLowerCase(), category: "service" }).returning().get();
  return db
    .insert(response_items)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: a.words, status: "approved", owner_approved_by: DEMO_ACTOR_ID, owner_approved_at: daysAgo(33) })
    .returning()
    .get().response_item_id;
});

const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: DEMO_ACTOR_ID, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [], submitted_at: daysAgo(31) });
if (!r.ok) throw new Error(r.error);
const waiting = libraryInbox(db).open.filter((c) => ids.some((id) => c.id === `response_item:${id}`)).length;
console.log(`Sent bid seeded: ${waiting} of ${ids.length} answers wait in From RFPs.`);
