import { and, eq, gt, gte, inArray, like, max, ne, notInArray, or, sql } from "drizzle-orm";
import { notSignetsOwn } from "@/lib/domain/actor-kind";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { answer_outcome_marks, proposed_changes, requirements, response_items, sme_questions, source_references, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { sha256Hex } from "@/lib/text/hash";
import { readySections } from "@/lib/write/sections";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * Undo this turn takes back a version a
 * turn wrote: a draft of Draft all's or of one question, a copy of the answer it repeats, or older
 * words restored. The version is withdrawn only while it is still the question's newest, exactly
 * what the act left, and nobody has done anything with it since; otherwise it stays, named in the
 * list Undo shows. A version that stays never keeps the others: each is its own answer, so Undo
 * goes on past it (`alone`).
 *
 * Withdrawing deletes that version and the sources only it made, puts its question's status back
 * when the act moved it, and appends `response_item.draft_withdrawn` naming the event it reverses.
 * The event stays, and so do the model's run and the retrieval it read (`ai_runs`,
 * `retrieval_snapshots`): the record keeps what was spent and read. The version before it is the
 * answer again, untouched. A question the drafter declined keeps its reason, as a declined
 * question does after any run: that the library can't answer it is still true.
 */

type Drafted = {
  requirement_id?: unknown;
  version?: unknown;
  text_sha256?: unknown;
  requirement_status_before?: unknown;
  /** The question's status once the act was done: `drafted` after a draft or a copy, left as it was by a restore. */
  requirement_status?: unknown;
  from_response_item_id?: unknown;
};

/** Why one draft stays, in the app's words; Undo goes on to the others. */
const stays = (why: string) => ({ ok: false as const, why, alone: true as const });

/** Every export of the RFP's words: a file someone may have edited and could bring back against this version. */
const EXPORTS = or(like(workflow_events.event_type, "export.%"), eq(workflow_events.event_type, "proposal.downloaded"));

/** Why the draft stays, or null when it is exactly what the drafter left and nothing has happened to it since. */
function touched(db: Db, e: WorkflowEventRow, row: typeof response_items.$inferSelect, m: Drafted): string | null {
  const requirement_id = row.requirement_id;
  if (typeof m.text_sha256 !== "string") return "It cannot be checked against what was drafted, so it stays.";
  const newest = db.select({ v: max(response_items.version) }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).get()?.v;
  if (row.version !== newest || row.version !== m.version) return "A newer version was saved since, so it stays.";
  if (sha256Hex(row.response_text) !== m.text_sha256) return "Its words changed since, so it stays.";
  if (isApprovedStatus(row.status) || row.owner_approved_at || row.final_approved_at) return "It was approved since, so it stays.";
  // Anything a person or an agent did on the answer or its question after the draft: an edit, a send-back, a review link, a check decision.
  // A take back and its put back (D-506b) leave the draft exactly as it was, so they are not work on it.
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(
      and(
        gt(workflow_events.sequence, e.sequence),
        notSignetsOwn(),
        inArray(workflow_events.related_object_id, [row.response_item_id, requirement_id]),
        notInArray(workflow_events.event_type, ["response_item.draft_withdrawn", "response_item.draft_put_back"]),
      ),
    )
    .get();
  if (since) return "Someone worked on it since, so it stays.";
  // A section marked ready with this very version, and words proposed against it: both came after it.
  if ([...readySections(db, row.rfp_id).values()].some((s) => s.versions[requirement_id] === row.version)) return "Its section was marked ready since, so it stays.";
  const proposed = and(eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, requirement_id), gte(proposed_changes.current_version, row.version));
  if (db.select({ id: proposed_changes.proposed_change_id }).from(proposed_changes).where(proposed).get()) return "New words were proposed for it since, so it stays.";
  if (db.select({ id: answer_outcome_marks.mark_id }).from(answer_outcome_marks).where(eq(answer_outcome_marks.response_item_id, row.response_item_id)).get()) return "Its outcome was marked since, so it stays.";
  // A question Undo withdrew first (it takes the newest first) asked nobody.
  if (db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(and(eq(sme_questions.response_item_id, row.response_item_id), ne(sme_questions.status, "withdrawn"))).get())
    return "An expert was asked about it, so it stays.";
  if (db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.rfp_id, row.rfp_id), gt(workflow_events.sequence, e.sequence), EXPORTS)).get())
    return "The RFP was exported since, so this draft may be in a file someone has. It stays.";
  const shipped = sql`exists (select 1 from json_each(${submission_receipts.shipped_response_item_ids}) where value = ${row.response_item_id})`;
  if (db.select({ id: submission_receipts.submission_receipt_id }).from(submission_receipts).where(shipped).get()) return "It went out in a submission, so it stays.";
  // A copy made from it (a reworded question, D-124) keeps it, unless that copy was withdrawn first: Undo takes the newest first.
  const copied = sql`exists (select 1 from json_each(${response_items.change_history}) where json_extract(value, '$.from_response_item_id') = ${row.response_item_id})`;
  if (db.select({ id: response_items.response_item_id }).from(response_items).where(and(eq(response_items.rfp_id, row.rfp_id), copied)).get()) return "Another answer was copied from it, so it stays.";
  // Its question is where the act left it: drafted, unless the act recorded it left the status alone.
  const status = db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get()?.s;
  if (status !== (typeof m.requirement_status === "string" ? m.requirement_status : "drafted")) return "Its question changed since, so it stays.";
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

/** Withdraws one version the turn wrote (a draft, a copy or restored words), or says why it stays. */
export const withdrawDraft: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as Drafted;
  const row = e.related_object_id ? db.select().from(response_items).where(eq(response_items.response_item_id, e.related_object_id)).get() : undefined;
  if (!row) return stays("It is not there any more.");
  const why = touched(db, e, row, m);
  if (why) return stays(why);
  const before = typeof m.requirement_status_before === "string" ? m.requirement_status_before : null;
  withdrawVersion(db, row, { principal: by.principal, reason: by.reason ?? UNDID, status_before: before, copied: typeof m.from_response_item_id === "string", link: reverses(e, by) });
  return { ok: true };
};

/**
 * Takes one answer version out, keeping it and the sources only it made on its `response_item.draft_withdrawn` event,
 * so Put back can bring it back as it was (D-506b). Undo this turn uses it after its own checks; D-521 uses it when a
 * person removes, retypes or joins away a question whose only drafting work is Signet's (`setAsideSignetWork`).
 */
export function withdrawVersion(
  db: Db,
  row: typeof response_items.$inferSelect,
  o: { principal: Parameters<typeof appendEvent>[1]; reason: string; status_before: string | null; copied?: boolean; link: Record<string, unknown> },
): void {
  const sources = ownSources(db, row, { from_response_item_id: o.copied ? "copy" : undefined });
  // D-506b: the version and the sources only it made, kept on the event, so Put back the first drafts can bring them back as they were.
  const kept = { row, sources: sources.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, sources)).all() : [] };
  const status_at = db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, row.requirement_id)).get()?.s ?? null;
  db.delete(response_items).where(eq(response_items.response_item_id, row.response_item_id)).run();
  if (sources.length) db.delete(source_references).where(inArray(source_references.source_reference_id, sources)).run();
  const before = o.status_before;
  if (before) db.update(requirements).set({ status: before as typeof requirements.$inferSelect.status }).where(eq(requirements.requirement_id, row.requirement_id)).run();
  appendEvent(db, o.principal, {
    rfp_id: row.rfp_id,
    event_type: "response_item.draft_withdrawn",
    previous_state: row.status,
    new_state: null,
    reason: o.reason,
    related_object_type: "response_item",
    related_object_id: row.response_item_id,
    metadata: { requirement_id: row.requirement_id, version: row.version, requirement_status: before, requirement_status_at: status_at, sources_removed: sources.length, kept, ...o.link },
  });
}

/** What a `response_item.draft_withdrawn` event kept: the version and the sources only it made. */
export type KeptDraft = { row: typeof response_items.$inferInsert & { response_item_id: string; requirement_id: string }; sources: Array<typeof source_references.$inferInsert> };

/**
 * Brings a withdrawn version back as it was kept, with its missing sources, and its question's status when nobody moved it
 * since; appends `response_item.draft_put_back` with `link`. Put back the first drafts (D-506b) and D-521's Undo of a row
 * edit both use it; each decides first whether the question still has room for the version.
 */
export function restoreVersion(
  db: Db,
  w: { kept: KeptDraft; status_at: string | null; status_after: string | null },
  o: { principal: Parameters<typeof appendEvent>[1]; reason: string; link: Record<string, unknown> },
): void {
  const have = new Set(
    w.kept.sources.length
      ? db.select({ id: source_references.source_reference_id }).from(source_references).where(inArray(source_references.source_reference_id, w.kept.sources.map((x) => x.source_reference_id!))).all().map((r) => r.id)
      : [],
  );
  const missing = w.kept.sources.filter((x) => !have.has(x.source_reference_id!));
  if (missing.length) db.insert(source_references).values(missing).run();
  db.insert(response_items).values(w.kept.row).run();
  // Its question goes back to the status it had, unless someone moved it since.
  const now = db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, w.kept.row.requirement_id)).get()?.s;
  if (w.status_at && w.status_after && now === w.status_after) db.update(requirements).set({ status: w.status_at as typeof requirements.$inferSelect.status }).where(eq(requirements.requirement_id, w.kept.row.requirement_id)).run();
  appendEvent(db, o.principal, {
    rfp_id: w.kept.row.rfp_id,
    event_type: "response_item.draft_put_back",
    previous_state: null,
    new_state: w.kept.row.status ?? "drafted",
    reason: o.reason,
    related_object_type: "response_item",
    related_object_id: w.kept.row.response_item_id,
    metadata: { requirement_id: w.kept.row.requirement_id, version: w.kept.row.version, ...o.link },
  });
}

/**
 * Older words a turn brought back come off the same way, and so does a graphic it put in, took out
 * or moved (D-233), and a field beside the answer it set (D-563). Only those: a person's own edit of the words is
 * never a turn's.
 */
export const withdrawRestored: Reverser = (db, e, by) => withdrawDraft(db, e, by);
withdrawRestored.takes = (e) => {
  const m = e.metadata as { restored_from?: unknown; figure?: unknown; field?: unknown } | null;
  return typeof m?.restored_from === "number" || typeof m?.figure === "string" || (typeof m?.field === "object" && m.field !== null);
};
