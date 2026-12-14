/**
 * D-627 shots only (not part of the app): after the UI fixture, four invented bids that went out, each with a few
 * approved answers and its receipt recorded through the app's own writer, so Library › From RFPs shows its list of
 * bids. Run it with `FIXTURE_SEED_EXTRA=scripts/seed-from-rfps-bids-shots.ts scripts/fixture-server.sh <port> <db>`.
 * Nothing calls a model. Every name here is invented.
 */
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { recordReceipt } from "@/lib/export/submission";
import { libraryInbox } from "@/lib/library/inbox";

const db = openDb(process.env.DATABASE_PATH!);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const ASKS = [
  ["Describe your schedule for keeping and destroying account records.", "Account records are kept for seven years after an account closes, then destroyed under a signed log. Paper is shredded on site, and the log is kept for audit."],
  ["How do you train collectors to handle complaints?", "Every collector completes complaint training before the first call and again each year. Supervisors review recorded calls each week."],
  ["Describe your disaster recovery testing.", "TSI tests recovery of its call and account systems twice a year against a written plan, and records each result for the client."],
  ["How do you report results to the client?", "The client receives a monthly report of placements, payments and returns, with a call each quarter to review it."],
  ["Describe how you verify a debtor's identity.", "A collector confirms two items of identity from the account record before discussing the debt, as the call script requires."],
  ["Describe your staffing for this account.", "A named account manager leads a team sized to the monthly placements, with a supervisor for every twelve collectors."],
] as const;

const BIDS = [
  { name: "Lakeview Water District RFP 24-11 Billing Recovery", issuer: "Lakeview Water District", sent: 4, n: 5 },
  { name: "Harbor County Health System Self-Pay Recovery", issuer: "Harbor County Health System", sent: 12, n: 6 },
  { name: "North Ridge University Student Accounts", issuer: "North Ridge University", sent: 25, n: 3 },
  { name: "Cedar State Department of Revenue Collections", issuer: "Cedar State Department of Revenue", sent: 40, n: 4 },
];

let waiting = 0;
for (const b of BIDS) {
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: b.name, issuer_name: b.issuer, line_of_business: "ARM", lifecycle_state: "final_qa", submission_deadline: daysAgo(b.sent) } as never)
    .returning()
    .get();
  const ids = ASKS.slice(0, b.n).map(([ask, words], ordinal) => {
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: ask, normalized_requirement: ask.toLowerCase(), category: "service" }).returning().get();
    return db
      .insert(response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: `${words} (${b.issuer})`, status: "approved", owner_approved_by: DEMO_ACTOR_ID, owner_approved_at: daysAgo(b.sent + 2) })
      .returning()
      .get().response_item_id;
  });
  const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: DEMO_ACTOR_ID, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [], submitted_at: daysAgo(b.sent) });
  if (!r.ok) throw new Error(r.error);
  waiting += libraryInbox(db).open.filter((c) => ids.some((id) => c.id === `response_item:${id}`)).length;
}
// Bids marked sent with no receipt and no proposal added: the folded "sent bids are not in the Library yet" line.
const SENT = [
  ["Pine Valley Utilities Collections RFP", "Pine Valley Utilities", 6],
  ["Eastport Medical Center Early Out", "Eastport Medical Center", 15],
  ["Summit County Court Fines Recovery", "Summit County", 30],
] as const;
for (const [name, issuer, sent] of SENT)
  db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: issuer, line_of_business: "ARM", lifecycle_state: "submitted", submission_state: "confirmed", submission_deadline: daysAgo(sent) } as never).run();
console.log(`Bids seeded: ${waiting} answers wait in From RFPs across ${BIDS.length} bids.`);
