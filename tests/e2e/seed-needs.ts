/**
 * Upload-to-draft P3: an RFP at drafting with one answer in each Needs you state the held-undo RFP lacks: a blank
 * (To confirm), a question changed after its draft, Library to read, and Not drafted, so draft-needs-you.spec.ts can
 * count the focus card's dark buttons in every state. It sits beside the other RFPs; nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Needs You Electric - Metering Services", issuer_name: "Needs You Electric", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 15 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get();
const question = (ordinal: number, label: string, text: string) =>
  db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [] }).returning().get();
const answer = (requirement_id: string, text: string) => {
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id, response_text: text, version: 1, status: "drafted", created_at: new Date(Date.now() - 3_600_000).toISOString() }).run();
  db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, requirement_id)).run();
};

const blank = question(0, "N-1", "State the year TSI began reading meters.");
answer(blank.requirement_id, "TSI began reading meters in [To confirm: first year of meter reading].");
const moved = question(1, "N-2", "Describe how you read meters in winter. Include safety steps.");
answer(moved.requirement_id, "Our readers follow a winter route plan and carry ice gear.");
// The question's words changed after the answer was written (D-521).
recordEvent(db, { rfp_id: rfp.rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: "nikki.parker", correlation_id: "needs-moved", related_object_type: "requirement", related_object_id: moved.requirement_id, metadata: { changed: ["requirement_text"], before: { requirement_text: "Describe how you read meters in winter." }, after: { requirement_text: moved.requirement_text } } });
const read = question(2, "N-3", "Describe your meter reading schedule.");
answer(read.requirement_id, "We read every meter once a month on a fixed route.");
question(3, "N-4", "List the meter brands your readers are trained on.");
