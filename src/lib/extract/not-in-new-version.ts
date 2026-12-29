import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { package_items, requirement_gates, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { setAsideSignetWork } from "@/lib/draft/untouched";
import { isApprovedStatus } from "@/lib/review/approved";
import { label } from "@/lib/rfp/labels";
import { AWAITING_STATES, CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { requirementDependents } from "./edit";
import { REMOVED_STATUS } from "./outline";
import { REQUIREMENT_REVERSERS } from "./requirement-undo";
import { rowsOnlyFromUnreadFiles } from "./sources";
import { settleGateWithRow } from "./row-gate";
import { NOT_IN_NEW_VERSION, NOT_IN_NEW_VERSION_REVERSERS, OPEN_QUESTION, ours, TAKEN_OFF, withdrawOpenQuestions } from "./withdrawn-questions";
import { rowNamer } from "./row-name";

/**
 * D-524 PR 2. Questions the buyer's new version no longer asks. After a read again, a row whose
 * citations all point at a file that is not read now (a replaced file, or one set to background) came
 * only from the old version. D-521 already takes Signet's untouched drafts off such rows; the rows
 * left have a person's work on them, so a person removes them, in one act, after a preview that
 * lists every row with what is on it.
 *
 * The act removes each row as Remove does, even with a draft: the drafts, expert questions and
 * comments stay in the record, and Signet's own waiting work is set aside as Remove sets it aside.
 * It withdraws the row's open expert questions under the same act. A row with a gate is refused, as
 * Remove refuses it: the gate is recorded first, on Requirements. Undo takes back all of it; Put back
 * on one row brings back that row and its expert questions (withdrawn-questions.ts).
 */

export { NOT_IN_NEW_VERSION, TAKEN_OFF } from "./withdrawn-questions";

export interface DroppedRow {
  id: string;
  /** Its number, or its place in the list ("#40"). */
  label: string;
  text: string;
  /** The file it came from, by name. */
  file: string;
  /** Its newest answer's status in the list's words, or null when it has none. */
  answer: string | null;
  approved: boolean;
  questions: number;
  /** It has a gate not recorded as not a gate; removing it records the gate as Not a gate (D-545), as Remove does. */
  gate: boolean;
}

/** The rows that came only from files not read now, approved answers first, then in list order. */
export function droppedRows(db: Db, rfp_id: string): DroppedRow[] {
  return describeRows(db, rfp_id, rowsOnlyFromUnreadFiles(db, rfp_id));
}

/** Rows, each with the one file it came from, as Remove from the list shows them: approved answers first, then in list order. */
export function describeRows(db: Db, rfp_id: string, only: ReadonlyArray<{ id: string; file: string }>): DroppedRow[] {
  if (!only.length) return [];
  const ids = only.map((r) => r.id);
  const fileOf = new Map(only.map((r) => [r.id, r.file] as const));
  const names = new Map(
    db
      .select({ id: package_items.package_item_id, name: package_items.original_filename, display: package_items.normalized_display_name })
      .from(package_items)
      // A file taken off the package still names its rows.
      .where(eq(package_items.rfp_id, rfp_id))
      .all()
      .map((f) => [f.id, f.name ?? f.display] as const),
  );
  const rows = chunked(ids, (part) => db.select().from(requirements).where(inArray(requirements.requirement_id, part)).all());
  const answers = new Map<string, { version: number; status: string }>();
  for (const a of chunked(ids, (part) => db.select({ r: response_items.requirement_id, version: response_items.version, status: response_items.status }).from(response_items).where(inArray(response_items.requirement_id, part)).all())) {
    const was = answers.get(a.r);
    if (!was || a.version > was.version) answers.set(a.r, { version: a.version, status: a.status });
  }
  const questions = countBy(chunked(ids, (part) => db.select({ r: sme_questions.requirement_id }).from(sme_questions).where(and(inArray(sme_questions.requirement_id, part), inArray(sme_questions.status, [...OPEN_QUESTION]))).all()).flatMap((q) => (q.r ? [q.r] : [])));
  // As requirementDependents reads a gate: any gate not recorded as not a gate.
  const gated = new Set(chunked(ids, (part) => db.select({ r: requirement_gates.requirement_id }).from(requirement_gates).where(and(inArray(requirement_gates.requirement_id, part), ne(requirement_gates.final_disposition, "not_a_gate"))).all()).map((g) => g.r));
  const named = rowNamer(db, rfp_id);
  return rows
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((r) => {
      const a = answers.get(r.requirement_id);
      return {
        id: r.requirement_id,
        label: named(r),
        text: r.requirement_text,
        file: names.get(fileOf.get(r.requirement_id)!) ?? "",
        answer: a ? label(a.status) : null,
        approved: isApprovedStatus(a?.status),
        questions: questions.get(r.requirement_id) ?? 0,
        gate: gated.has(r.requirement_id),
      };
    })
    .sort((a, b) => Number(b.approved) - Number(a.approved));
}

/** What Remove from the list would remove now, or why it can't. Every id must be a row on the list now. Reads and never writes. */
export function takeOffPreview(db: Db, input: { rfp_id: string; requirement_ids: readonly string[] }): { ok: true; rows: DroppedRow[] } | { ok: false; message: string } {
  if (!input.requirement_ids.length) return { ok: false, message: "Choose at least one question to remove from the list." };
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP is gone. Reload the page." };
  if (CLOSED_STATES.has(rfp.state) || AWAITING_STATES.has(rfp.state)) return { ok: false, message: "The RFP is sent or closed, so its list stays as it is." };
  const dropped = new Map(droppedRows(db, input.rfp_id).map((r) => [r.id, r] as const));
  const rows: DroppedRow[] = [];
  for (const id of new Set(input.requirement_ids)) {
    const r = dropped.get(id);
    if (!r) {
      const row = db.select({ label: requirements.source_label, status: requirements.status, rfp: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, id)).get();
      if (!row || row.rfp !== input.rfp_id) return { ok: false, message: "A question in the list is not on this RFP. Reload the page." };
      if (row.status === REMOVED_STATUS) return { ok: false, message: `${row.label ?? "A question"} is removed already. Reload the page.` };
      return { ok: false, message: `${row.label ?? "A question"} still comes from a file Signet reads, so it stays on the list.` };
    }
    rows.push(r);
  }
  return { ok: true, rows };
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Removes the rows, with their open expert questions, under the principal's correlation id, so Undo takes all of it
 * back. A row's answers stay where they are; Signet's own waiting work on it is set aside, as Remove sets it aside.
 */
export function takeOffList(db: Db, principal: Principal, input: { rfp_id: string; requirement_ids: readonly string[] }): { ok: boolean; message: string; batch?: string } {
  const p = takeOffPreview(db, input);
  if (!p.ok) return p;
  const { questions, gates } = db.transaction((t) => takeOffRows(txDb(t), principal, input.rfp_id, p.rows));
  const approved = p.rows.filter((r) => r.approved).length;
  return { ok: true, message: `${count(p.rows.length, "question")} removed from the list${approved ? `, ${approved} with an approved answer` : ""}.${questions ? ` ${count(questions, "expert question")} withdrawn.` : ""}${gates ? ` ${count(gates, "gate")} recorded as Not a gate.` : ""}`, batch: principal.correlation_id };
}

/**
 * The writes of Remove from the list, for rows `takeOffPreview` passed, inside the caller's transaction and under the
 * principal's correlation id: each row's open expert questions are withdrawn, Signet's waiting work set aside, and the row
 * taken off. Returns how many expert questions were withdrawn. Undo of adding files uses it too, with its own `reason` (ingest/remove-files.ts).
 */
export function takeOffRows(
  tx: Db,
  principal: Principal,
  rfp_id: string,
  rows: readonly DroppedRow[],
  reason: string = TAKEN_OFF,
  gateNotes = "The question comes only from a file Signet no longer reads.",
): { questions: number; gates: number } {
  let questions = 0;
  let gates = 0;
  for (const v of rows) {
    const row = tx.select().from(requirements).where(eq(requirements.requirement_id, v.id)).get()!;
    questions += withdrawOpenQuestions(tx, principal, rfp_id, row.requirement_id);
    if (requirementDependents(tx, row.requirement_id).signet) setAsideSignetWork(tx, row.requirement_id, { principal, correlation_id: principal.correlation_id });
    // D-545: its gate never holds it; recorded as Not a gate in the same act, and the toast's Undo puts it back.
    const gate = settleGateWithRow(tx, { requirement_id: row.requirement_id, actor_id: principal.actor_id, correlation_id: principal.correlation_id, notes: gateNotes });
    if (gate) gates++;
    tx.update(requirements).set({ kind: "boilerplate", heading_level: null, status: REMOVED_STATUS }).where(eq(requirements.requirement_id, row.requirement_id)).run();
    appendEvent(tx, principal, {
      rfp_id,
      event_type: "requirement.removed",
      previous_state: row.kind,
      new_state: REMOVED_STATUS,
      reason,
      related_object_type: "requirement",
      related_object_id: row.requirement_id,
      metadata: { text: row.requirement_text, label: row.source_label, kind: row.kind, heading_level: row.heading_level, status: row.status, reason: NOT_IN_NEW_VERSION, answer: v.answer, approved: v.approved, ...(gate ? { gate_with_row: gate } : {}) },
    });
  }
  return { questions, gates };
}

function chunked<T>(ids: readonly string[], read: (part: string[]) => T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 500) out.push(...read(ids.slice(i, i + 500)));
  return out;
}

function countBy(keys: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

/** The reason the events of the toast's Undo carry, which Activity shows beside them. */
export const TAKE_OFF_UNDONE = "Undo on Files and checks put this back.";

/**
 * The toast's Undo: every row the act took off comes back, with its asks, newest first, each while nothing has happened to
 * it since. A row or ask someone changed since stays, and the others still come back.
 */
export function undoTakeOff(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .filter((e) => ours(e)) as WorkflowEventRow[];
  if (!events.some((e) => e.event_type === "requirement.removed")) return { ok: false, message: "Nothing was removed, so there is nothing to put back." };
  const by: Reversing = { principal, undoes_turn: input.batch, reason: TAKE_OFF_UNDONE };
  const { back, stayed } = db.transaction((t) => {
    const tx = txDb(t);
    let back = 0;
    let stayed = 0;
    for (const e of events) {
      const done = (e.event_type === "requirement.removed" ? REQUIREMENT_REVERSERS["requirement.removed"] : NOT_IN_NEW_VERSION_REVERSERS[e.event_type as keyof typeof NOT_IN_NEW_VERSION_REVERSERS])?.(tx, e, by);
      if (e.event_type !== "requirement.removed") continue;
      if (done?.ok) back++;
      else stayed++;
    }
    return { back, stayed };
  });
  if (!back) return { ok: false, message: "Nothing came back: each question was put back or changed since." };
  return { ok: true, message: `${count(back, "question")} back on the list.${stayed ? ` ${count(stayed, "question")} ${stayed === 1 ? "stays" : "stay"} as ${stayed === 1 ? "it is" : "they are"}, since someone changed ${stayed === 1 ? "it" : "them"}.` : ""}` };
}
