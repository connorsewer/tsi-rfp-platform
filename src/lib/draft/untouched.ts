import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, response_items, workflow_events } from "@/lib/domain/schema";
import { restoreVersion, withdrawVersion, type KeptDraft } from "./draft-undo";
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

/** Whether a person has worked on this one question's drafting, by the same rule as `personDraftWork`. */
export function personWorkedOn(db: Db, requirement_id: string): boolean {
  const versions = db.select({ id: response_items.response_item_id, by: response_items.edited_by, status: response_items.status, owner: response_items.owner_approved_at, final: response_items.final_approved_at }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).all();
  if (versions.some((r) => r.by || r.owner || r.final || !BEFORE_APPROVAL.has(r.status))) return true;
  // A version a person asked Signet to rewrite, with their note, is theirs to keep, as in `personDraftWork` (Code, 14 Nov).
  if (versions.length && db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.event_type, "response_item.drafted"), inArray(workflow_events.related_object_id, versions.map((v) => v.id)), isNotNull(sql`json_extract(${workflow_events.metadata}, '$.revised_from')`))).get()) return true;
  return db
    .select({ decision: proposed_changes.decision, by: proposed_changes.decided_by })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, requirement_id)))
    .all()
    .some((g) => g.decision === "rejected" && !!g.by && g.by !== GUESS_SET_ASIDE_BY);
}

/** Whether a best guess on this question waits for a person. */
export function guessWaits(db: Db, requirement_id: string): boolean {
  return !!db
    .select({ id: proposed_changes.proposed_change_id })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, requirement_id), eq(proposed_changes.decision, "pending")))
    .get();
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

/** Who sets aside or puts back: the person's id, how they acted, and the correlation of the event written. */
export type Actor = Pick<Principal, "actor_id" | "correlation_id" | "via">;

/** The reason a set-aside draft or guess carries, which Activity shows beside it. */
export const SET_ASIDE = "The question was removed or changed, so Signet's draft went with it.";
/** The reason one brought back carries. */
export const SET_ASIDE_BACK = "Undo brought the question back, and Signet's draft with it.";

/**
 * D-521. A person removes, retypes or joins away a question whose only drafting work is Signet's: each version of its
 * answer is withdrawn and kept (`withdrawVersion`), and its waiting best guess is set aside, under the edit's own
 * correlation (`set_aside_by`), never a run's. Undo of that edit puts them back (`putBackSetAside`).
 */
export function setAsideSignetWork(db: Db, requirement_id: string, by: { principal: Actor; correlation_id: string; reason?: string }): number {
  const versions = db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(desc(response_items.version)).all();
  for (const row of versions) withdrawVersion(db, row, { principal: by.principal, reason: by.reason ?? SET_ASIDE, status_before: null, link: { set_aside_by: by.correlation_id } });
  const guesses = db
    .update(proposed_changes)
    .set({ decision: "rejected", decided_by: GUESS_SET_ASIDE_BY, decided_at: new Date().toISOString(), note: `${SET_ASIDE_NOTE}${by.correlation_id}` })
    .where(and(eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, requirement_id), eq(proposed_changes.decision, "pending")))
    .run().changes;
  return versions.length + guesses;
}

/** A set-aside guess's note names the edit, so its Undo finds it. */
const SET_ASIDE_NOTE = "set aside by ";

/** Undo of the edit: each version and guess it set aside on this question comes back, while the question has room for it. */
export function putBackSetAside(db: Db, requirement_id: string, by: { principal: Actor; correlation_id: string; reason?: string; link?: Record<string, unknown> }): number {
  if (db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).get()) return 0;
  const setBy = sql`json_extract(${workflow_events.metadata}, '$.set_aside_by')`;
  const ofRow = sql`json_extract(${workflow_events.metadata}, '$.requirement_id')`;
  const withdrawn = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.draft_withdrawn"), eq(setBy, by.correlation_id), eq(ofRow, requirement_id)))
    .orderBy(asc(workflow_events.sequence))
    .all();
  let n = 0;
  for (const e of withdrawn) {
    const m = (e.metadata ?? {}) as { kept?: KeptDraft; requirement_status_at?: unknown; requirement_status?: unknown };
    if (!m.kept?.row) continue;
    restoreVersion(db, { kept: m.kept, status_at: null, status_after: null }, { principal: by.principal, reason: by.reason ?? SET_ASIDE_BACK, link: { puts_back: e.event_id, ...by.link } });
    n++;
  }
  n += db
    .update(proposed_changes)
    .set({ decision: "pending", decided_by: null, decided_at: null, note: null })
    .where(and(eq(proposed_changes.target_id, requirement_id), eq(proposed_changes.decision, "rejected"), eq(proposed_changes.note, `${SET_ASIDE_NOTE}${by.correlation_id}`)))
    .run().changes;
  return n;
}
