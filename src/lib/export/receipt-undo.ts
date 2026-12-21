import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent, type WorkflowEventRow } from "@/lib/domain/events";
import { outcome_records, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { CRM_WRITE_EVENT } from "@/lib/crm/write-back";
import { putBackCarried, takeBackCarried, type CarriedBack } from "@/lib/library/carry";
import { sentAnswerIds } from "@/lib/library/sent-answers";
import { lowerLabel } from "@/lib/rfp/labels";
import { count } from "@/lib/format/count";
import { reverses, UNDID, type Reversal, type Reverser, type Reversing } from "@/lib/actions/reverse";
import { latestLiveReceipt, liveReceipts, receiptById, restoreReceipt, withdrawReceipt } from "./receipts";

/**
 * D-572: taking a receipt back, and putting it back. The receipt is withdrawn, never deleted, so it reads as never
 * recorded (receipts.ts). What it did comes back too, each part only while it still holds what the receipt left:
 * - the RFP's state, unless another live receipt or an outcome stands, or the receipt is older than the record of the
 *   state before it (then the state stays and the result says so);
 * - what the carry (D-226) wrote for the answers only this receipt sent: updates get their words before back, added
 *   entries are archived, and one changed since stays by name;
 * - From RFPs, since only a live receipt feeds it (D-566).
 * A person's own Add or Dismiss in From RFPs stays: it has its own Undo. A date already written to Zoho stays in Zoho.
 * Putting it back is the same record again, and the carry's words come back the same way.
 */

type StateSet = { lifecycle_state: string; submission_state: string; blocker: string | null };

interface Withdrawn {
  receipt_id: string;
  /** The carry's decisions it undid (inbox.ts `decidedIds` and carry.ts read these). */
  undecided: string[];
  back: CarriedBack[];
  /** The state it put back, from and to; null when the state stayed. */
  state: { from: StateSet; to: StateSet } | null;
}

export type ReceiptUndo = { ok: true; message: string } | { ok: false; message: string };

const recordedEvent = (db: Db, receipt_id: string) =>
  db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "submission.receipt_recorded"), eq(workflow_events.related_object_id, receipt_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();

const lastWithdrawn = (db: Db, receipt_id: string) =>
  db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "submission.receipt_withdrawn"), eq(workflow_events.related_object_id, receipt_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();

/** Whether a sync wrote the submission date to this RFP's Zoho record. */
function zohoHasDate(db: Db, rfp_id: string): boolean {
  return !!db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, CRM_WRITE_EVENT), eq(workflow_events.rfp_id, rfp_id), sql`json_extract(${workflow_events.metadata}, '$.fields.Submission_Date') is not null`))
    .get();
}

/** The state the receipt left and the one before it, when the receipt's event kept both. */
function stateEnds(e: WorkflowEventRow | undefined): { before: StateSet; after: StateSet } | null {
  const m = (e?.metadata ?? {}) as { before?: { submission_state: string; blocker: string | null }; after?: { submission_state: string } };
  if (!e || !m.before || !m.after || !e.previous_state || !e.new_state) return null;
  return {
    before: { lifecycle_state: e.previous_state, submission_state: m.before.submission_state, blocker: m.before.blocker },
    after: { lifecycle_state: e.new_state, submission_state: m.after.submission_state, blocker: null },
  };
}

const holds = (rfp: StateSet, s: StateSet) => rfp.lifecycle_state === s.lifecycle_state && rfp.submission_state === s.submission_state && (rfp.blocker ?? null) === (s.blocker ?? null);

function setState(db: Db, rfp_id: string, s: StateSet): void {
  db.update(rfp_opportunities)
    .set({ lifecycle_state: s.lifecycle_state as RfpLifecycleState, submission_state: s.submission_state as never, blocker: s.blocker, updated_at: new Date().toISOString() })
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .run();
}

/**
 * Takes a live receipt back. `reverses` is the event this undoes when Undo this turn or a page's Undo runs it (the receipt's
 * own recorded event); the More item runs it without one.
 */
export function takeBackReceipt(db: Db, input: { receipt_id: string; actor_id: string; reverses?: Record<string, unknown>; reason?: string }): ReceiptUndo {
  const receipt = receiptById(db, input.receipt_id);
  if (!receipt) return { ok: false, message: "No such receipt." };
  if (receipt.withdrawn_at) return { ok: false, message: "That receipt was already taken back." };
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const rfp = t.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, receipt.rfp_id)).get()!;
    const at = new Date().toISOString();
    withdrawReceipt(t, receipt.submission_receipt_id, input.actor_id, at);

    // The answers only this receipt sent leave From RFPs; one another live receipt names stays sent, with its carry.
    const stillSent = sentAnswerIds(t, { rfp_id: receipt.rfp_id });
    const leaving = receipt.shipped_response_item_ids.filter((id) => !stillSent.has(id));
    const { back, stays } = takeBackCarried(t, { response_item_ids: leaving, actor_id: input.actor_id, why: `The receipt for ${rfp.rfp_name} was taken back, so the words from before are back.` });

    const lines: string[] = [];
    let state: Withdrawn["state"] = null;
    const now: StateSet = { lifecycle_state: rfp.lifecycle_state, submission_state: rfp.submission_state, blocker: rfp.blocker };
    const ends = stateEnds(recordedEvent(t, receipt.submission_receipt_id));
    const outcome = t.select({ id: outcome_records.outcome_record_id }).from(outcome_records).where(eq(outcome_records.rfp_id, receipt.rfp_id)).get();
    if (latestLiveReceipt(t, receipt.rfp_id)) lines.push("The RFP stays sent: another receipt is on record.");
    else if (outcome) lines.push("The RFP stays closed because an outcome was recorded.");
    else if (!ends) lines.push(`The RFP stays ${lowerLabel(rfp.lifecycle_state)}: this receipt is older than the record of the state before it.`);
    else if (!holds(now, ends.after)) lines.push(`The RFP stays ${lowerLabel(rfp.lifecycle_state)}: its state changed after the receipt.`);
    else {
      setState(t, receipt.rfp_id, ends.before);
      state = { from: now, to: ends.before };
      lines.push(`The state is back to ${lowerLabel(ends.before.lifecycle_state)}.`);
    }

    const meta: Withdrawn = { receipt_id: receipt.submission_receipt_id, undecided: back.map((b) => b.event_id), back, state };
    recordEvent(t, {
      rfp_id: receipt.rfp_id,
      event_type: "submission.receipt_withdrawn",
      actor_id: input.actor_id,
      actor_type: "user",
      correlation_id: `submission-${receipt.rfp_id}`,
      previous_state: state ? state.from.lifecycle_state : null,
      new_state: state ? state.to.lifecycle_state : null,
      reason: input.reason ?? null,
      related_object_type: "submission_receipt",
      related_object_id: receipt.submission_receipt_id,
      metadata: { ...meta, answers_left: leaving.length, stays, ...(input.reverses ?? {}) },
    });
    const parts = [
      `Receipt taken back. ${count(leaving.length, "answer")} left From RFPs${back.length ? `, and the Library gave back ${count(back.length, "entry", "entries")}` : ""}.`,
      ...lines,
      ...stays,
      ...(zohoHasDate(t, receipt.rfp_id) ? ["Zoho still shows the submitted date."] : []),
    ];
    return { ok: true as const, message: parts.join(" ") };
  });
}

/** Puts a taken-back receipt back: the same record, its state and the carry's words, each while it holds what the take-back left. */
export function putBackReceipt(db: Db, input: { receipt_id: string; actor_id: string; reverses?: Record<string, unknown>; reason?: string }): ReceiptUndo {
  const receipt = receiptById(db, input.receipt_id);
  if (!receipt) return { ok: false, message: "No such receipt." };
  if (!receipt.withdrawn_at) return { ok: false, message: "That receipt is on record already." };
  const taken = lastWithdrawn(db, receipt.submission_receipt_id);
  const meta = (taken?.metadata ?? {}) as Partial<Withdrawn>;
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    restoreReceipt(t, receipt.submission_receipt_id);
    const { stays } = putBackCarried(t, { back: meta.back ?? [], actor_id: input.actor_id, why: "The receipt was put back, so the carried words are back." });
    const rfp = t.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, receipt.rfp_id)).get()!;
    const lines: string[] = [];
    if (meta.state) {
      const now: StateSet = { lifecycle_state: rfp.lifecycle_state, submission_state: rfp.submission_state, blocker: rfp.blocker };
      if (holds(now, meta.state.to)) setState(t, receipt.rfp_id, meta.state.from);
      else lines.push(`The RFP stays ${lowerLabel(rfp.lifecycle_state)}: its state changed after the receipt was taken back.`);
    }
    recordEvent(t, {
      rfp_id: receipt.rfp_id,
      event_type: "submission.receipt_restored",
      actor_id: input.actor_id,
      actor_type: "user",
      correlation_id: `submission-${receipt.rfp_id}`,
      reason: input.reason ?? null,
      related_object_type: "submission_receipt",
      related_object_id: receipt.submission_receipt_id,
      // The take-back it undoes, so its undecided carry decisions count again.
      metadata: { receipt_id: receipt.submission_receipt_id, stays, ...(taken ? { reverses: taken.event_id, reverses_type: taken.event_type } : {}), ...(input.reverses ?? {}) },
    });
    return { ok: true as const, message: ["Receipt put back.", ...lines, ...stays].join(" ") };
  });
}

/** Undo this turn and a page's Undo: a receipt comes back off the record, and a take-back comes back on. */
export const RECEIPT_REVERSERS = {
  "submission.receipt_recorded": (db: Db, e: WorkflowEventRow, by: Reversing): Reversal => {
    if (!e.related_object_id) return { ok: false, why: "That receipt is not on record." };
    const r = takeBackReceipt(db, { receipt_id: e.related_object_id, actor_id: by.principal.actor_id, reverses: reverses(e, by), reason: by.reason ?? UNDID });
    return r.ok ? { ok: true } : { ok: false, why: r.message };
  },
  "submission.receipt_withdrawn": (db: Db, e: WorkflowEventRow, by: Reversing): Reversal => {
    if (!e.related_object_id) return { ok: false, why: "That receipt is not on record." };
    const r = putBackReceipt(db, { receipt_id: e.related_object_id, actor_id: by.principal.actor_id, reverses: reverses(e, by), reason: by.reason ?? UNDID });
    return r.ok ? { ok: true } : { ok: false, why: r.message };
  },
} satisfies Record<string, Reverser>;

/** What taking the receipt back would do, read without writing: the More item and Ask's card say it. */
export function takeBackPreview(db: Db, receipt_id: string): { ok: true; says: string; leaving: number } | { ok: false; message: string } {
  const receipt = receiptById(db, receipt_id);
  if (!receipt) return { ok: false, message: "No such receipt." };
  if (receipt.withdrawn_at) return { ok: false, message: "That receipt was already taken back." };
  const leaving = receipt.shipped_response_item_ids.filter((id) => !otherNames(db, receipt.rfp_id, receipt.submission_receipt_id, id)).length;
  return { ok: true, leaving, says: `Take back this receipt: ${count(leaving, "answer")} ${leaving === 1 ? "leaves" : "leave"} From RFPs` };
}

/** Whether a live receipt other than this one names the answer. */
function otherNames(db: Db, rfp_id: string, receipt_id: string, response_item_id: string): boolean {
  return liveReceipts(db, { rfp_id }).some((r) => r.submission_receipt_id !== receipt_id && r.shipped_response_item_ids.includes(response_item_id));
}
