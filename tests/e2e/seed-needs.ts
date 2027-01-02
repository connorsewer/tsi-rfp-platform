/**
 * D-658: an RFP at drafting with one answer in each Needs you state the held-undo RFP lacks: a blank
 * (To confirm), a question changed after its draft, Library to read, and Not drafted, so draft-needs-you.spec.ts can
 * count the focus card's dark buttons in every state. It sits beside the other RFPs; nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { ai_runs, answer_comments, proposed_changes, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { bindingPromptHash } from "@/lib/review/binding";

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
recordEvent(db, { rfp_id: rfp.rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: "lead.writer", correlation_id: "needs-moved", related_object_type: "requirement", related_object_id: moved.requirement_id, metadata: { changed: ["requirement_text"], before: { requirement_text: "Describe how you read meters in winter." }, after: { requirement_text: moved.requirement_text } } });
const read = question(2, "N-3", "Describe your meter reading schedule.");
answer(read.requirement_id, "We read every meter once a month on a fixed route.");
db.insert(answer_comments).values({ rfp_id: rfp.rfp_id, requirement_id: read.requirement_id, comment_id: "needs-open-comment", thread_id: "needs-open-comment", body: "Say which day of the month.", author_id: "lead.writer", author_name: "Lead Writer" }).run();
question(3, "N-4", "List the meter brands your readers are trained on.");
// A best guess whose answer was taken back since: it cannot be kept, so the question is simply not drafted.
const stale = question(4, "N-5", "State how many meters each reader visits in a day.");
db.insert(proposed_changes).values({ rfp_id: rfp.rfp_id, source: "best_guess", batch_id: "needs-stale", target_type: "response_item", target_id: stale.requirement_id, base_version: 1, base_text: "", current_version: 1, proposed_text: "Each reader visits [To confirm: meters a day] meters.", decision: "pending", created_by: "system" }).run();

/**
 * A longer RFP with 6 clean answers, so the clean line shows, and 18 Library answers to read,
 * so Needs you lists 15 and then "Show N more". Clean is the D-530 recipe from clean-approve.test.ts: checked, a
 * commitment read below the line, a cited claim, full confidence, no blanks.
 */
const long = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Long List Gas - Field Services", issuer_name: "Long List Gas", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 20 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
  .returning()
  .get();
const FULL = { source_support: 1, requirement_coverage: 1, freshness: 1, promise_risk: 1, overall: 1 };
const TOPICS = ["field crews", "safety training", "vehicle checks", "customer notices", "meter access", "leak reports", "work orders", "shift cover", "data security", "quality checks", "storm plans", "call scripts", "route planning", "staff badges", "site photos", "billing holds", "language help", "service hours", "spare parts", "travel time", "supervisor visits", "monthly reports", "complaint handling", "contract start"];
TOPICS.forEach((topic, i) => {
  const text = `Describe your approach to ${topic}.`;
  const req = db.insert(requirements).values({ rfp_id: long.rfp_id, ordinal: i, source_label: `L-${i + 1}`, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [], status: "drafted" }).returning().get();
  const words = `TSI has a written plan for ${topic}, kept up to date by the operations team.`;
  const clean = i < 6;
  const item = db
    .insert(response_items)
    .values({
      rfp_id: long.rfp_id,
      requirement_id: req.requirement_id,
      response_text: words,
      version: 1,
      status: "drafted",
      created_at: new Date(Date.now() - 3_600_000).toISOString(),
      ...(clean ? { claims: [{ claim_text: words, source_ids: ["lib-1"], support_class: "direct_source" as const }], governance_flags: [], confidence_profile: FULL } : {}),
    })
    .returning()
    .get();
  if (!clean) return;
  recordEvent(db, { correlation_id: "long-clean", rfp_id: long.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance.runGovernance", related_object_type: "response_item", related_object_id: item.response_item_id });
  db.insert(ai_runs).values({ correlation_id: "long-clean", task_id: "JUDGE", task_version: "1.0.0", kind: "judge", provider: "openai", model_id: "judge-model", judge_adapter: "typesafe", prompt_hash: bindingPromptHash(text, words), schema_version: "1", status: "ok", output: { answers: [{ kind: "noul", id: "binding", probability: 0.05 }] } }).run();
});
