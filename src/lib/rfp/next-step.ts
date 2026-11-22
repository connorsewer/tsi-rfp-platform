import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { endOfDayOrNull } from "@/lib/time/zone";
import { isDone } from "./lifecycle";
import { listsOpenWork, openLead, rfpOpenWork } from "./open-work-lines";

/**
 * D-213. An RFP's next step in a person's words ("Waiting on the buyer's addendum"), set on the handoff card
 * or from Ask. It shows on the RFP list and the card over open work's next line and Today's acts. D-481 step 5:
 * nothing else writes `next_action`, and the line clears by itself when the item it was written over is done:
 * from drafting, open work's lead line (its check); before that, or with nothing open, the stage. It is a pure
 * read, so a check that opens again (an addendum, an edited answer) brings the line back. A line set before
 * step 5 has no `over` and holds until a person takes it off.
 */
type Rfp = typeof rfp_opportunities.$inferSelect;
export type NextStepMark = NonNullable<Rfp["next_action_set"]>;

/** What a person's line was written over: open work's lead check from drafting, else the stage. */
export type NextStepOver = NonNullable<NextStepMark["over"]>;

/** The checks open on the RFP now, for `personNextStep`; null where open work is not the list (before drafting). */
export type OpenChecks = ReadonlySet<string> | null;

/**
 * The person's line, while it holds: the column still reads its words, the RFP is not sent or closed, and the
 * item it was written over is still open (its check among `open`, or the RFP still at its stage).
 */
export function personNextStep(rfp: Pick<Rfp, "next_action" | "next_action_set" | "lifecycle_state">, open: OpenChecks): NextStepMark | null {
  const m = rfp.next_action_set;
  if (!m || rfp.next_action === null || m.text !== rfp.next_action || isDone(rfp.lifecycle_state)) return null;
  if (!m.over) return m;
  return "check" in m.over ? (open?.has(m.over.check) ? m : null) : m.over.stage === rfp.lifecycle_state ? m : null;
}

/**
 * A person's line that the RFP no longer shows because the work it was set over is done (Design, D-481 step 5):
 * Activity names it with a press that puts it back, so it never goes without a trace. Null while it holds, once a
 * person removed it, and on a sent or closed RFP.
 */
export function clearedNextStep(db: Db, rfp_id: string): (NextStepMark & { due: string | null }) | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const m = rfp?.next_action_set;
  if (!rfp || !m || m.text !== rfp.next_action || isDone(rfp.lifecycle_state)) return null;
  if (personNextStep(rfp, overNow(db, rfp).open)) return null;
  return { ...m, due: rfp.next_action_due_at };
}

/** The open checks and the item a line set now is written over, from one open-work read. */
function overNow(db: Db, rfp: Rfp): { open: OpenChecks; over: NextStepOver } {
  if (!listsOpenWork(rfp.lifecycle_state)) return { open: null, over: { stage: rfp.lifecycle_state } };
  const { lines, next } = rfpOpenWork(db, rfp.rfp_id);
  const lead = openLead(lines, next);
  return { open: new Set(lines.map((l) => l.check)), over: lead.line ? { check: lead.line.check } : { stage: rfp.lifecycle_state } };
}

/** The three columns a set writes, as the event keeps them on each side for Undo this turn. */
export interface NextStepSide {
  next_action: string | null;
  next_action_due_at: string | null;
  next_action_set: NextStepMark | null;
}

export const sideOf = (rfp: Rfp): NextStepSide => ({ next_action: rfp.next_action, next_action_due_at: rfp.next_action_due_at, next_action_set: rfp.next_action_set ?? null });

export const NEXT_STEP_MAX = 160;

/** `before` and `after` are the columns as written (for the event and Undo); `shown` is the line people saw before, if any. */
export type NextStepPlan = { ok: true; rfp: Rfp; before: NextStepSide; after: NextStepSide; shown: string | null } | { ok: false; message: string };

/**
 * What a set would write. `text` null takes the person's line off; `due` is a `YYYY-MM-DD` day,
 * null for none, undefined to keep the one the line has.
 */
export function planNextStep(db: Db, input: { rfp_id: string; text: string | null; due?: string | null; actor_id?: string; at?: string }): NextStepPlan {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isDone(rfp.lifecycle_state)) return { ok: false, message: "It is sent or closed, so it has no next step." };
  const before = sideOf(rfp);
  const { open, over } = overNow(db, rfp);
  const mine = personNextStep(rfp, open);
  if (input.text === null) {
    if (!mine) return { ok: false, message: "It has no next step of yours to take off." };
    return { ok: true, rfp, before, after: { next_action: null, next_action_due_at: null, next_action_set: null }, shown: mine.text };
  }
  const text = input.text.trim().replace(/\s+/g, " ").replace(/\.$/, "");
  if (!text) return { ok: false, message: "Say what happens next." };
  if (text.length > NEXT_STEP_MAX) return { ok: false, message: `Keep it to one line, ${NEXT_STEP_MAX} characters at most.` };
  const due = input.due === undefined ? (mine ? rfp.next_action_due_at : null) : input.due ? endOfDayOrNull(input.due) : null;
  if (input.due && !due) return { ok: false, message: "Choose the day it is due." };
  if (mine && mine.text === text && (rfp.next_action_due_at ?? null) === due) return { ok: false, message: "That is the next step already." };
  // Kept over a re-set of the same line, so editing its due day does not move what it waits on.
  const keep = mine && mine.text === text ? mine.over : undefined;
  return { ok: true, rfp, before, after: { next_action: text, next_action_due_at: due, next_action_set: { text, by: input.actor_id ?? "", at: input.at ?? new Date().toISOString(), over: keep ?? over } }, shown: mine?.text ?? null };
}

export type NextStepResult = { ok: true; message: string } | { ok: false; message: string };

export function setNextStep(db: Db, input: { rfp_id: string; text: string | null; due?: string | null; actor_id: string }): NextStepResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const plan = planNextStep(db, input);
  if (!plan.ok) return plan;
  const { rfp, before, after } = plan;
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(rfp_opportunities).set({ ...after, updated_at: at }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    recordEvent(tx, {
      correlation_id: rfp.rfp_id,
      rfp_id: rfp.rfp_id,
      event_type: "rfp.next_step_set",
      previous_state: before.next_action,
      new_state: after.next_action,
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { before, after, updated_at_before: rfp.updated_at, updated_at: at },
    });
  });
  return { ok: true, message: input.text === null ? "Took your next step off. The RFP list shows the app's again." : "Next step saved. It shows on the RFP list until you remove it or the work it is about is done." };
}

/**
 * The reverse of `rfp.next_step_set`, for Undo this turn (`@/lib/actions/reverse`): the three columns
 * go back while they still read as the set left them, by the same kind of event with the sides swapped.
 */
export const reverseNextStep: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: NextStepSide; after?: NextStepSide; updated_at?: unknown; updated_at_before?: unknown };
  const rfp = e.rfp_id ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.rfp_id)).get() : undefined;
  if (!rfp) return { ok: false, why: "That RFP cannot be found, so there is nothing to put back." };
  if (!m.before || !m.after) return { ok: false, why: "The record does not say what the next step was before, so it stays as it is now." };
  if (canonical(sideOf(rfp)) !== canonical(m.after)) return { ok: false, why: "The RFP's next step has changed since, so it stays as it is now." };
  const untouched = rfp.updated_at === m.updated_at && typeof m.updated_at_before === "string";
  db.update(rfp_opportunities)
    .set({ ...m.before, updated_at: untouched ? (m.updated_at_before as string) : new Date().toISOString() })
    .where(eq(rfp_opportunities.rfp_id, rfp.rfp_id))
    .run();
  appendEvent(db, by.principal, {
    rfp_id: rfp.rfp_id,
    event_type: "rfp.next_step_set",
    previous_state: e.new_state,
    new_state: e.previous_state,
    reason: UNDID,
    related_object_type: "rfp_opportunity",
    related_object_id: rfp.rfp_id,
    metadata: { before: m.after, after: m.before, ...reverses(e, by) },
  });
  return { ok: true };
};
