import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { department_asks, package_items, requirements, response_items, sme_questions, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { isApprovedStatus } from "@/lib/review/approved";
import { settleRfp } from "@/lib/review/gate-verdicts";
import { label } from "@/lib/rfp/labels";
import { REMOVED_STATUS } from "./outline";
import { REQUIREMENT_REVERSERS } from "./requirement-undo";
import { rowsOnlyFromUnreadFiles } from "./sources";

/**
 * D-524 PR 2. Questions the buyer's new version no longer asks. After a read again, a row whose
 * citations all point at a file that is not read now (a replaced file, or one set to background) came
 * only from the old version. D-521 already takes Signet's untouched drafts off such rows; the rows
 * left have a person's work on them, so a person takes them off, in one act, after a preview that
 * lists every row with what is on it.
 *
 * The act sets each row to removed, as Remove does, even with a draft: the drafts, expert questions
 * and comments stay in the record. It withdraws the row's open expert questions and takes back its
 * open department asks under the same act, so nobody keeps working on a question the buyer dropped.
 * Undo takes back all of it; Put back on one row brings back that row and its asks.
 */

/** The reason every event of the act carries in its metadata, and which the reversers below take. */
export const NOT_IN_NEW_VERSION = "not_in_new_version";
/** The reason Activity shows beside each row the act took off. */
export const TAKEN_OFF = "The buyer's new version does not ask this question.";

/** An expert question still out: not answered and not withdrawn. */
const OPEN_QUESTION = ["draft", "pending_dispatch_approval", "approved_for_dispatch", "awaiting_response", "overdue"] as const;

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
  asks: number;
}

/** The rows that came only from files not read now, approved answers first, then in list order. */
export function droppedRows(db: Db, rfp_id: string): DroppedRow[] {
  const only = rowsOnlyFromUnreadFiles(db, rfp_id);
  if (!only.length) return [];
  const ids = only.map((r) => r.id);
  const fileOf = new Map(only.map((r) => [r.id, r.file] as const));
  const names = new Map(
    db
      .select({ id: package_items.package_item_id, name: package_items.original_filename, display: package_items.normalized_display_name })
      .from(package_items)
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
  const asks = countBy(chunked(ids, (part) => db.select({ r: department_asks.requirement_id }).from(department_asks).where(and(inArray(department_asks.requirement_id, part), eq(department_asks.state, "open"))).all()).map((a) => a.r));
  return rows
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((r) => {
      const a = answers.get(r.requirement_id);
      return {
        id: r.requirement_id,
        label: r.source_label ?? `#${r.ordinal + 1}`,
        text: r.requirement_text,
        file: names.get(fileOf.get(r.requirement_id)!) ?? "",
        answer: a ? label(a.status) : null,
        approved: isApprovedStatus(a?.status),
        questions: questions.get(r.requirement_id) ?? 0,
        asks: asks.get(r.requirement_id) ?? 0,
      };
    })
    .sort((a, b) => Number(b.approved) - Number(a.approved));
}

/** What Take off the list would take off now, or why it can't. Every id must be a row on the list now. Reads and never writes. */
export function takeOffPreview(db: Db, input: { rfp_id: string; requirement_ids: readonly string[] }): { ok: true; rows: DroppedRow[] } | { ok: false; message: string } {
  if (!input.requirement_ids.length) return { ok: false, message: "Choose at least one question to take off the list." };
  const dropped = new Map(droppedRows(db, input.rfp_id).map((r) => [r.id, r] as const));
  const rows: DroppedRow[] = [];
  for (const id of new Set(input.requirement_ids)) {
    const r = dropped.get(id);
    if (!r) {
      const row = db.select({ label: requirements.source_label, status: requirements.status, rfp: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, id)).get();
      if (!row || row.rfp !== input.rfp_id) return { ok: false, message: "A question in the list is not on this RFP. Reload the page." };
      if (row.status === REMOVED_STATUS) return { ok: false, message: `${row.label ?? "A question"} is off the list already. Reload the page.` };
      return { ok: false, message: `${row.label ?? "A question"} still comes from a file Signet reads, so it stays on the list.` };
    }
    rows.push(r);
  }
  return { ok: true, rows };
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Takes the rows off the list, with their open expert questions and department asks, under the principal's
 * correlation id, so Undo takes all of it back. A row's answers stay where they are.
 */
export function takeOffList(db: Db, principal: Principal, input: { rfp_id: string; requirement_ids: readonly string[] }): { ok: boolean; message: string; batch?: string } {
  const p = takeOffPreview(db, input);
  if (!p.ok) return p;
  const done = db.transaction((t) => {
    const tx = txDb(t);
    let questions = 0;
    let asks = 0;
    for (const v of p.rows) {
      const row = tx.select().from(requirements).where(eq(requirements.requirement_id, v.id)).get()!;
      for (const q of tx.select().from(sme_questions).where(and(eq(sme_questions.requirement_id, row.requirement_id), inArray(sme_questions.status, [...OPEN_QUESTION]))).all()) {
        tx.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
        appendEvent(tx, principal, {
          rfp_id: input.rfp_id,
          event_type: "sme_question.withdrawn",
          previous_state: q.status,
          new_state: "withdrawn",
          reason: TAKEN_OFF,
          related_object_type: "sme_question",
          related_object_id: q.sme_question_id,
          metadata: { reason: NOT_IN_NEW_VERSION, requirement_id: row.requirement_id, domain: q.domain },
        });
        questions++;
      }
      const at = new Date().toISOString();
      for (const a of tx.select().from(department_asks).where(and(eq(department_asks.requirement_id, row.requirement_id), eq(department_asks.state, "open"))).all()) {
        tx.update(department_asks).set({ state: "taken_back", closed_by: principal.actor_id, closed_at: at }).where(eq(department_asks.department_ask_id, a.department_ask_id)).run();
        appendEvent(tx, principal, {
          rfp_id: input.rfp_id,
          event_type: "department.ask_taken_back",
          previous_state: "open",
          new_state: "taken_back",
          reason: TAKEN_OFF,
          related_object_type: "department_ask",
          related_object_id: a.department_ask_id,
          metadata: { reason: NOT_IN_NEW_VERSION, requirement_id: row.requirement_id, department_id: a.department_id, send_id: a.send_id },
        });
        asks++;
      }
      tx.update(requirements).set({ kind: "boilerplate", heading_level: null, status: REMOVED_STATUS }).where(eq(requirements.requirement_id, row.requirement_id)).run();
      appendEvent(tx, principal, {
        rfp_id: input.rfp_id,
        event_type: "requirement.removed",
        previous_state: row.kind,
        new_state: REMOVED_STATUS,
        reason: TAKEN_OFF,
        related_object_type: "requirement",
        related_object_id: row.requirement_id,
        metadata: { text: row.requirement_text, label: row.source_label, kind: row.kind, heading_level: row.heading_level, status: row.status, reason: NOT_IN_NEW_VERSION, answer: v.answer, approved: v.approved },
      });
    }
    return { questions, asks };
  });
  // A gate whose row left, or whose department ask ended, counts again without it.
  if (done.asks || p.rows.length) settleRfp(db, input.rfp_id, principal.actor_id);
  const also = [done.questions ? count(done.questions, "expert question") : null, done.asks ? count(done.asks, "department ask") : null].filter(Boolean);
  const approved = p.rows.filter((r) => r.approved).length;
  return { ok: true, message: `${count(p.rows.length, "question")} removed from the list${approved ? `, ${approved} with an approved answer` : ""}.${also.length ? ` ${also.join(" and ")} withdrawn.` : ""}`, batch: principal.correlation_id };
}

/** Whether the event was written by Take off the list. */
const ours = (e: WorkflowEventRow) => (e.metadata as { reason?: unknown } | null)?.reason === NOT_IN_NEW_VERSION;

/** The newest event on a record, so a reverse runs only while nothing happened to it since. */
function newestOn(db: Db, id: string) {
  return db.select({ id: workflow_events.event_id }).from(workflow_events).where(eq(workflow_events.related_object_id, id)).orderBy(desc(workflow_events.sequence)).get();
}

/** An expert question the act withdrew goes back to where it was, while nothing has happened to it since. */
const reverseWithdrawnQuestion: Reverser = (db, e, by) => {
  const q = e.related_object_id ? db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get() : undefined;
  if (!q) return { ok: false, why: "The expert question is gone.", alone: true };
  if (q.status !== "withdrawn" || newestOn(db, q.sme_question_id)?.id !== e.event_id) return { ok: false, why: "Someone changed the expert question since, so it stays as it is.", alone: true };
  const back = (e.previous_state ?? "pending_dispatch_approval") as (typeof OPEN_QUESTION)[number];
  db.update(sme_questions).set({ status: back }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "sme_question.put_back",
    previous_state: "withdrawn",
    new_state: back,
    reason: by.reason ?? null,
    related_object_type: "sme_question",
    related_object_id: q.sme_question_id,
    metadata: { ...reverses(e, by), requirement_id: q.requirement_id, domain: q.domain },
  });
  return { ok: true };
};
reverseWithdrawnQuestion.takes = ours;

/** A department ask the act took back is open again, unless the department has another open ask on that row now. */
const reverseTakenBackAsk: Reverser = (db, e, by) => {
  const a = e.related_object_id ? db.select().from(department_asks).where(eq(department_asks.department_ask_id, e.related_object_id)).get() : undefined;
  if (!a) return { ok: false, why: "The department ask is gone.", alone: true };
  if (a.state !== "taken_back" || newestOn(db, a.department_ask_id)?.id !== e.event_id) return { ok: false, why: "The department ask changed since, so it stays as it is.", alone: true };
  const other = db
    .select({ id: department_asks.department_ask_id })
    .from(department_asks)
    .where(and(eq(department_asks.requirement_id, a.requirement_id), eq(department_asks.department_id, a.department_id), eq(department_asks.state, "open"), ne(department_asks.department_ask_id, a.department_ask_id)))
    .get();
  if (other) return { ok: false, why: "The department was asked about it again, so the earlier ask stays closed.", alone: true };
  db.update(department_asks).set({ state: "open", closed_by: null, closed_at: null }).where(eq(department_asks.department_ask_id, a.department_ask_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "department.asked",
    previous_state: "taken_back",
    new_state: "open",
    reason: by.reason ?? null,
    related_object_type: "department_ask",
    related_object_id: a.department_ask_id,
    metadata: { ...reverses(e, by), requirement_id: a.requirement_id, department_id: a.department_id, send_id: a.send_id },
  });
  settleRfp(db, a.rfp_id, by.principal.actor_id);
  return { ok: true };
};
reverseTakenBackAsk.takes = ours;

/** The act's own reversers, in the one registry. Its `requirement.removed` goes back by the row's own reverser. */
export const NOT_IN_NEW_VERSION_REVERSERS = {
  "sme_question.withdrawn": reverseWithdrawnQuestion,
  "department.ask_taken_back": reverseTakenBackAsk,
} as const;

/**
 * Put back on one row the act took off brings back that row's expert questions and department asks too,
 * each while nothing has happened to it since. Called after the row itself is back.
 */
export function putBackAsks(db: Db, by: Pick<Reversing, "principal" | "reason">, removal: WorkflowEventRow): void {
  if (!ours(removal) || !removal.related_object_id || !removal.rfp_id) return;
  const withdrawn = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, removal.rfp_id), eq(workflow_events.correlation_id, removal.correlation_id), inArray(workflow_events.event_type, ["sme_question.withdrawn", "department.ask_taken_back"])))
    .all()
    .filter((e) => ours(e as WorkflowEventRow) && (e.metadata as { requirement_id?: unknown } | null)?.requirement_id === removal.related_object_id);
  const reversing: Reversing = { principal: by.principal, reason: by.reason, undoes_turn: removal.correlation_id };
  for (const e of withdrawn as WorkflowEventRow[]) NOT_IN_NEW_VERSION_REVERSERS[e.event_type as keyof typeof NOT_IN_NEW_VERSION_REVERSERS](db, e, reversing);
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
    .filter((e) => ours(e as WorkflowEventRow)) as WorkflowEventRow[];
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
  settleRfp(db, input.rfp_id, principal.actor_id);
  if (!back) return { ok: false, message: "Nothing came back: each question was put back or changed since." };
  return { ok: true, message: `${count(back, "question")} back on the list.${stayed ? ` ${count(stayed, "question")} ${stayed === 1 ? "stays" : "stay"} as ${stayed === 1 ? "it is" : "they are"}, since someone changed ${stayed === 1 ? "it" : "them"}.` : ""}` };
}
