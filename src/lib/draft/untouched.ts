import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, response_items, workflow_events } from "@/lib/domain/schema";
import { GUESS_SET_ASIDE_BY } from "./guess-hold";

/**
 * D-521 (Signet Lite stops A2 with A12): which drafting work on a question is still Signet's alone. Drafting no longer
 * waits for a person to confirm a file's list, so first drafts reach rows that list review may still remove, retype,
 * split or join, and a re-read may still correct. Signet's own work must not freeze those rows; a person's must.
 *
 * Per question and run-agnostic: a first-drafts run, a person's Draft all and a best guess all count as Signet's work
 * while nobody has changed them. A person has worked on a question's drafting when any version of its answer was
 * written by a person (`edited_by`) or rewritten from a person's revision note (Revise, its `response_item.drafted`
 * carries `revised_from`), or has gone past review (approved or final), or when a person rejected a best
 * guess on it. Comments, expert questions, outcome marks and the rest are read where they are today
 * (`touchedRequirementIds`), not here.
 */

/** Answer statuses a draft holds before any person approves it. */
const BEFORE_APPROVAL = new Set<string>(["not_started", "drafted", "needs_source", "needs_domain_review", "owner_review"]);

/** The questions whose drafting a person has worked on: an answer version they wrote or approved, or a best guess they rejected. */
export function personDraftWork(db: Db, rfp_id: string): Set<string> {
  const out = new Set<string>();
  for (const r of db
    .select({ id: response_items.requirement_id, by: response_items.edited_by, status: response_items.status, owner: response_items.owner_approved_at, final: response_items.final_approved_at })
    .from(response_items)
    .where(eq(response_items.rfp_id, rfp_id))
    .all()) {
    if (r.by || r.owner || r.final || !BEFORE_APPROVAL.has(r.status)) out.add(r.id);
  }
  // A version a person asked Signet to rewrite, with their note, is theirs to keep (Code, 14 Nov).
  for (const id of revisedQuestions(db, rfp_id)) out.add(id);
  for (const g of db
    .select({ id: proposed_changes.target_id, decision: proposed_changes.decision, by: proposed_changes.decided_by })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item")))
    .all()) {
    // A guess a person kept became their answer version above; one they removed is their decision and holds the question.
    if (g.decision === "rejected" && g.by && g.by !== GUESS_SET_ASIDE_BY) out.add(g.id);
  }
  return out;
}

/** The questions with a live version written from a person's revision note. */
function revisedQuestions(db: Db, rfp_id: string): Set<string> {
  const revised = sql`json_extract(${workflow_events.metadata}, '$.revised_from')`;
  const ids = db
    .select({ id: workflow_events.related_object_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.drafted"), isNotNull(revised)))
    .all()
    .map((e) => e.id)
    .filter((id): id is string => !!id);
  if (!ids.length) return new Set();
  const live = new Set(ids);
  return new Set(
    db
      .select({ item: response_items.response_item_id, id: response_items.requirement_id })
      .from(response_items)
      .where(eq(response_items.rfp_id, rfp_id))
      .all()
      .filter((r) => live.has(r.item))
      .map((r) => r.id),
  );
}

/** The questions that carry drafting work, a draft or a waiting best guess, that is Signet's alone. */
export function untouchedSignetWork(db: Db, rfp_id: string): Set<string> {
  const person = personDraftWork(db, rfp_id);
  const out = new Set<string>();
  for (const r of db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()) if (!person.has(r.id)) out.add(r.id);
  for (const g of db
    .select({ id: proposed_changes.target_id })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.decision, "pending")))
    .all())
    if (!person.has(g.id)) out.add(g.id);
  return out;
}
