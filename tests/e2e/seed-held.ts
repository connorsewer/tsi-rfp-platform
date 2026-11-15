/**
 * D-522: an RFP at drafting with two answer changes and one best guess waiting, so held-undo.spec.ts can press Accept,
 * Reject and Keep and take them back. It sits beside the other RFPs (never over them), and nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { proposed_changes, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Held Undo Water District - Billing Services", issuer_name: "Held Undo Water District", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 12 * 86_400_000).toISOString(), submission_timezone: "America/Chicago" })
  .returning()
  .get();
const question = (ordinal: number, label: string, text: string) =>
  db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [] }).returning().get();
const change = (requirement_id: string, base_text: string, proposed_text: string, base_version: number, source: "chat" | "best_guess") =>
  db.insert(proposed_changes).values({ rfp_id: rfp.rfp_id, source, batch_id: `held-${source}`, target_type: "response_item", target_id: requirement_id, base_version, base_text, current_version: base_version, proposed_text, decision: "pending", created_by: source === "best_guess" ? "system" : "nikki.parker" }).run();

const answered = [
  question(0, "H-1", "Describe how you send bills to customers each month."),
  question(1, "H-2", "Describe how you handle a customer who disputes a bill."),
];
const words = ["We send bills by mail and email on the first business day.", "A disputed bill is held while a specialist reviews it."];
answered.forEach((q, i) => {
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: words[i], version: 1, status: "drafted" }).run();
  db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, q.requirement_id)).run();
  change(q.requirement_id, words[i], `${words[i]} Customers can choose paper or email in the portal.`, 1, "chat");
});
const blank = question(2, "H-3", "State how many billing specialists you employ.");
change(blank.requirement_id, "", "We employ [To confirm: number of billing specialists] billing specialists.", 0, "best_guess");

