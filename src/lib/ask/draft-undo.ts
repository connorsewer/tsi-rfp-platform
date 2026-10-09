import { and, eq, gt, inArray, like, ne, or, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { answer_outcome_marks, proposed_changes, requirements, response_items, sme_questions, source_references, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { sha256Hex } from "@/lib/text/hash";
import { readySections } from "@/lib/write/sections";

/**
 * WO-ask step 2 (S2d-2): Undo this turn takes back Draft all pressed on the turn's card. Each draft
 * the run wrote is withdrawn only while it is exactly what the drafter left and nobody has done
 * anything with it since; otherwise it stays, named in the list Undo shows. A draft that stays never
 * keeps the others: each is its own answer, so Undo goes on past it (`alone`).
 *
 * Withdrawing deletes the draft and the sources it made, puts its question's status back, and
 * appends `response_item.draft_withdrawn` naming the `drafted` event it reverses. The `drafted`
 * event stays, and so do the model's run and the retrieval it read (`ai_runs`, `retrieval_snapshots`):
 * the record keeps what was spent and read. A question the drafter declined keeps its reason, as a
 * declined question does after any run: that the library can't answer it is still true.
 */

type Drafted = { requirement_id?: unknown; version?: unknown; text_sha256?: unknown; requirement_status_before?: unknown; from_response_item_id?: unknown };

/** Why one draft stays, in the app's words; Undo goes on to the others. */
const stays = (why: string) => ({ ok: false as const, why, alone: true as const });

/** Every export of the RFP's words: a file someone may have edited and could bring back against this version. */
const EXPORTS = or(like(workflow_events.event_type, "export.%"), eq(workflow_events.event_type, "proposal.downloaded"));

/** Why the draft stays, or null when it is exactly what the drafter left and nothing has happened to it since. */
function touched(db: Db, e: WorkflowEventRow, row: typeof response_items.$inferSelect, m: Drafted): string | null {
  const requirement_id = row.requirement_id;
  if (typeof m.text_sha256 !== "string") return "It can't be checked against what was drafted, so it stays.";
  const versions = db.select({ v: response_items.version }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).all();
  if (versions.length !== 1 || row.version !== m.version) return "A newer version was saved since, so it stays.";
  if (sha256Hex(row.response_text) !== m.text_sha256) return "Its words changed since, so it stays.";
  if (row.status === "approved" || row.status === "final" || row.owner_approved_at || row.final_approved_at) return "It was approved since, so it stays.";
  // Anything a person or an agent did on the answer or its question after the draft: an edit, a send-back, a review link, a check decision.
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), ne(workflow_events.actor_type, "system"), inArray(workflow_events.related_object_id, [row.response_item_id, requirement_id])))
    .get();
  if (since) return "Someone worked on it since, so it stays.";
  if ([...readySections(db, row.rfp_id).values()].some((s) => requirement_id in s.versions)) return "Its section was marked ready since, so it stays.";
  if (db.select({ id: proposed_changes.proposed_change_id }).from(proposed_changes).where(and(eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, requirement_id))).get())
    return "New words were proposed for it since, so it stays.";
  if (db.select({ id: answer_outcome_marks.mark_id }).from(answer_outcome_marks).where(eq(answer_outcome_marks.response_item_id, row.response_item_id)).get()) return "Its outcome was marked since, so it stays.";
  // A question Undo withdrew first (S2d-3: it takes the newest first) asked nobody.
  if (db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(and(eq(sme_questions.response_item_id, row.response_item_id), ne(sme_questions.status, "withdrawn"))).get())
    return "An expert was asked about it, so it stays.";
  if (db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.rfp_id, row.rfp_id), gt(workflow_events.sequence, e.sequence), EXPORTS)).get())
    return "The RFP was exported since, so this draft may be in a file someone has. It stays.";
  const shipped = sql`exists (select 1 from json_each(${submission_receipts.shipped_response_item_ids}) where value = ${row.response_item_id})`;
  if (db.select({ id: submission_receipts.submission_receipt_id }).from(submission_receipts).where(shipped).get()) return "It went out in a submission, so it stays.";
  // A copy made from it (a reworded question, D-124) keeps it, unless that copy was withdrawn first: Undo takes the newest first.
  const copied = sql`exists (select 1 from json_each(${response_items.change_history}) where json_extract(value, '$.from_response_item_id') = ${row.response_item_id})`;
  if (db.select({ id: response_items.response_item_id }).from(response_items).where(and(eq(response_items.rfp_id, row.rfp_id), copied)).get()) return "Another answer was copied from it, so it stays.";
  const status = db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get()?.s;
  if (status !== "drafted") return "Its question changed since, so it stays.";
  return null;
}

/** The sources a draft made that no other answer cites. A copy cites the sources of the answer it copied, which stay with it. */
function ownSources(db: Db, row: typeof response_items.$inferSelect, m: Drafted): string[] {
  if (typeof m.from_response_item_id === "string" || !row.source_reference_ids.length) return [];
  const cited = new Set(
    db
      .select({ ids: response_items.source_reference_ids })
      .from(response_items)
      .where(and(eq(response_items.rfp_id, row.rfp_id), ne(response_items.response_item_id, row.response_item_id)))
      .all()
      .flatMap((r) => r.ids),
  );
  return row.source_reference_ids.filter((id) => !cited.has(id));
}

/** Withdraws one draft Draft all wrote in the turn, or says why it stays. */
export const withdrawDraft: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as Drafted;
  const row = e.related_object_id ? db.select().from(response_items).where(eq(response_items.response_item_id, e.related_object_id)).get() : undefined;
  if (!row) return stays("It isn't there any more.");
  const why = touched(db, e, row, m);
  if (why) return stays(why);

  const sources = ownSources(db, row, m);
  db.delete(response_items).where(eq(response_items.response_item_id, row.response_item_id)).run();
  if (sources.length) db.delete(source_references).where(inArray(source_references.source_reference_id, sources)).run();
  const before = typeof m.requirement_status_before === "string" ? m.requirement_status_before : null;
  if (before) db.update(requirements).set({ status: before as typeof requirements.$inferSelect.status }).where(eq(requirements.requirement_id, row.requirement_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: row.rfp_id,
    event_type: "response_item.draft_withdrawn",
    previous_state: row.status,
    new_state: null,
    reason: UNDID,
    related_object_type: "response_item",
    related_object_id: row.response_item_id,
    metadata: { requirement_id: row.requirement_id, version: row.version, requirement_status: before, sources_removed: sources.length, ...reverses(e, by) },
  });
  return { ok: true };
};
