import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { count } from "@/lib/format/count";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { GATE_BATCH_PREFIX, decideGate, type GateFinalDisposition } from "./gates";

/**
 * Upload-to-draft P2b-2: the gates on Start. Gates Signet suggested as met (`pass_candidate`, still unresolved) are marked in
 * one press, a person's act under their name, with an Undo. Gates Signet did not suggest are listed for a person, each
 * linking to its row. D-545: a gate is a record, never a stop, so notes are optional and nothing here waits on a gate.
 *
 * Each gate goes through `decideGate`, one event per gate under one `gates-` correlation, so Today's "Recorded N gates"
 * line keeps working. The events say `source: "start_suggested"` and keep what each gate had before (`was`), so Undo puts
 * back the decider, time and notes. Undo goes gate by gate: a gate someone changed since stays as they set it, and the
 * rest come back. The reverser takes only this press's events, never another disposition.
 *
 * A suggested gate is one nobody has decided: a person who recorded a gate as Unresolved, with their name, made a
 * choice, so that gate is listed for a person and never marked by the press.
 */

export const SUGGESTED_SOURCE = "start_suggested";
/** The note each gate carries when the person wrote none. */
export const SUGGESTED_NOTE = "Signet suggested it is met.";
/** Gates for a person the card lists before "Show N more" (Design: 15 at most). */
export const FOR_PERSON_SHOWN = 15;

export interface StartGateRow {
  gate_id: string;
  requirement_id: string;
  label: string | null;
  text: string;
}

/** The last press on this RFP while any of its gates still holds what the press wrote: who, when, and its Undo's batch. */
export interface SuggestedPress {
  batch: string;
  marked: number;
  by: string;
  at: string;
}

export interface StartGates {
  suggested: StartGateRow[];
  forPerson: StartGateRow[];
  forPersonTotal: number;
  last: SuggestedPress | null;
}

type GateEventMeta = { source?: unknown; with_row?: unknown; restored?: unknown; decided_at?: unknown; was?: { decided_by: string | null; decided_at: string | null; decision_notes: string | null } };
const meta = (e: Pick<WorkflowEventRow, "metadata">) => (e.metadata ?? {}) as GateEventMeta;

/** Whether an event is one gate of a Start press: never a removal's gate, an expert's pass or a put back. */
export const isSuggestedEvent = (e: Pick<WorkflowEventRow, "event_type" | "correlation_id" | "metadata">) =>
  e.event_type === "requirement_gate.disposition_recorded" && e.correlation_id.startsWith(GATE_BATCH_PREFIX) && meta(e).source === SUGGESTED_SOURCE && !meta(e).with_row && !meta(e).restored;

/** How many gates Start lists for a person, Signet's suggestions included: each still waits on a person's press. */
export function openGateCount(db: Db, rfp_id: string): number {
  return db.get<{ n: number }>(sql`select count(*) as n from requirement_gates where rfp_id = ${rfp_id} and final_disposition = 'unresolved'`).n;
}

export function startGates(db: Db, rfp_id: string): StartGates {
  const open = db
    .select({ gate_id: requirement_gates.gate_id, requirement_id: requirement_gates.requirement_id, classification: requirement_gates.system_classification, decided_by: requirement_gates.decided_by, label: requirements.source_label, text: requirements.requirement_text })
    .from(requirement_gates)
    .innerJoin(requirements, eq(requirements.requirement_id, requirement_gates.requirement_id))
    .where(and(eq(requirement_gates.rfp_id, rfp_id), eq(requirement_gates.final_disposition, "unresolved")))
    .orderBy(asc(requirements.ordinal))
    .all();
  const row = ({ gate_id, requirement_id, label, text }: (typeof open)[number]): StartGateRow => ({ gate_id, requirement_id, label, text });
  const isSuggested = (g: (typeof open)[number]) => g.classification === "pass_candidate" && !g.decided_by;
  const suggested = open.filter(isSuggested).map(row);
  const others = open.filter((g) => !isSuggested(g));
  return { suggested, forPerson: others.slice(0, FOR_PERSON_SHOWN).map(row), forPersonTotal: others.length, last: lastPress(db, rfp_id) };
}

/** How many presses back Start looks for one whose Undo still has something to put back. */
const PRESSES_READ = 20;

function lastPress(db: Db, rfp_id: string): SuggestedPress | null {
  const presses = db
    .select({ batch: workflow_events.correlation_id, last: sql<number>`max(${workflow_events.sequence})` })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement_gate.disposition_recorded"), like(workflow_events.correlation_id, `${GATE_BATCH_PREFIX}%`), sql`json_extract(${workflow_events.metadata}, '$.source') = ${SUGGESTED_SOURCE}`))
    .groupBy(workflow_events.correlation_id)
    .orderBy(desc(sql`max(${workflow_events.sequence})`))
    .limit(PRESSES_READ)
    .all();
  for (const { batch } of presses) {
    const held = batchEvents(db, rfp_id, batch).filter((e) => stillHeld(db, e) === "held");
    if (held.length) return { batch, marked: held.length, by: actorName(held[0].actor_id, peopleNames(db)), at: held[0].event_at };
  }
  return null;
}

/** One press's gate events, newest first, that nothing has reversed yet. */
function batchEvents(db: Db, rfp_id: string, batch: string): WorkflowEventRow[] {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.correlation_id, batch)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .filter(isSuggestedEvent);
  if (!events.length) return [];
  const reversed = new Set(
    db
      .select({ id: sql<string>`json_extract(${workflow_events.metadata}, '$.reverses')` })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(sql`json_extract(${workflow_events.metadata}, '$.reverses')`, events.map((e) => e.event_id))))
      .all()
      .map((r) => r.id),
  );
  return events.filter((e) => !reversed.has(e.event_id));
}

/** Whether the gate still holds what the press wrote: its decision and the press's time ("changed since" otherwise). */
function stillHeld(db: Db, e: WorkflowEventRow): "held" | "gone" | { changedBy: string | null } {
  const g = e.related_object_id ? db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, e.related_object_id)).get() : undefined;
  if (!g) return "gone";
  return g.final_disposition === e.new_state && g.decided_at === meta(e).decided_at ? "held" : { changedBy: g.decided_by };
}

type GateRow = typeof requirement_gates.$inferSelect;

/**
 * The gates a press would mark, or why it is refused, before any change: every open gate Signet suggested as met, or the
 * ones named. A gate someone decided meanwhile, or one Signet did not suggest, is refused with the reason. The act and its
 * preview on Ask's card both read this, so they refuse in the same words.
 */
export function suggestedGatesToMark(db: Db, input: { rfp_id: string; gate_ids?: string[] }): { ok: true; rows: GateRow[] } | { ok: false; message: string } {
  const asked = input.gate_ids ? [...new Set(input.gate_ids.filter(Boolean))] : null;
  if (asked && asked.length === 0) return { ok: false, message: "Choose at least one gate." };
  const rows = asked
    ? db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, asked)).all()
    : db.select().from(requirement_gates).where(and(eq(requirement_gates.rfp_id, input.rfp_id), eq(requirement_gates.final_disposition, "unresolved"), eq(requirement_gates.system_classification, "pass_candidate"), isNull(requirement_gates.decided_by))).all();
  if (!asked && rows.length === 0) return { ok: false, message: "Signet suggested no open gates as met." };
  if (asked && (rows.length !== asked.length || rows.some((g) => g.rfp_id !== input.rfp_id))) return { ok: false, message: "One of those gates is gone. Reload and try again." };
  if (rows.some((g) => g.system_classification !== "pass_candidate")) return { ok: false, message: "Only gates Signet suggested as met are marked together. Decide the others on their rows." };
  if (rows.some((g) => g.final_disposition !== "unresolved" || g.decided_by)) return { ok: false, message: "Someone decided one of those gates meanwhile. Reload and try again." };
  return { ok: true, rows };
}

/** The press: the gates `suggestedGatesToMark` names, each marked pass under the person's name, in one transaction. */
export function recordSuggestedGates(
  db: Db,
  input: { rfp_id: string; gate_ids?: string[]; notes?: string; actor_id: string },
): { ok: boolean; message: string; batch?: string } {
  if (!input.actor_id) return { ok: false, message: "Marking gates needs a named person." };
  const picked = suggestedGatesToMark(db, input);
  if (!picked.ok) return picked;
  const rows = picked.rows;
  const batch = `${GATE_BATCH_PREFIX}${input.rfp_id}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const notes = input.notes?.trim() || SUGGESTED_NOTE;
  db.transaction((tx) => {
    for (const g of rows) {
      const r = decideGate(txDb(tx), { gate_id: g.gate_id, final_disposition: "pass", decided_by: input.actor_id, notes, correlation_id: batch, source: SUGGESTED_SOURCE });
      if (!r.ok) throw new Error(r.error ?? "A gate could not be marked.");
    }
  });
  return { ok: true, message: `Marked ${count(rows.length, "gate")} as met.`, batch };
}

/**
 * One gate of a press taken back: it gets the decision, decider, time and notes it had before, while it still holds
 * what the press wrote. A gate someone changed since stays, `alone`, so Undo takes back the others. A gate the other Undo
 * already put back (Start's card, or Ask's) is left as it is, so the two never undo each other.
 */
export const reverseSuggestedGate: Reverser = Object.assign(
  (db: Db, e: WorkflowEventRow, by: Parameters<Reverser>[2]) => {
    if (alreadyReversed(db, e)) return { ok: false as const, why: "Undo already put that gate back.", alone: true as const };
    const held = stillHeld(db, e);
    if (held === "gone") return { ok: false as const, why: "That gate is gone, so there is nothing to put back.", alone: true as const };
    if (held !== "held") return { ok: false as const, why: held.changedBy ? `${actorName(held.changedBy, peopleNames(db))} changed it since, and it stays as they set it.` : "It was changed since, and it stays as it is now.", alone: true as const };
    const was = meta(e).was ?? { decided_by: null, decided_at: null, decision_notes: null };
    const previous = (e.previous_state ?? "unresolved") as GateFinalDisposition;
    db.update(requirement_gates).set({ final_disposition: previous, ...was }).where(eq(requirement_gates.gate_id, e.related_object_id!)).run();
    appendEvent(db, by.principal, {
      rfp_id: e.rfp_id,
      event_type: "requirement_gate.disposition_recorded",
      previous_state: e.new_state,
      new_state: previous,
      reason: by.reason ?? UNDID,
      related_object_type: "requirement_gate",
      related_object_id: e.related_object_id,
      metadata: { restored: true, ...reverses(e, by) },
    });
    return { ok: true as const };
  },
  { takes: isSuggestedEvent },
);

/** Whether a reversing event already names this one, from either Undo. */
function alreadyReversed(db: Db, e: WorkflowEventRow): boolean {
  return !!db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(e.rfp_id ? eq(workflow_events.rfp_id, e.rfp_id) : undefined, sql`json_extract(${workflow_events.metadata}, '$.reverses') = ${e.event_id}`))
    .get();
}

/** What one press's Undo would take back now: the gates that still hold what it wrote, and the rest it leaves. */
export function pressNow(db: Db, rfp_id: string, batch: string): { held: WorkflowEventRow[]; others: number } {
  const events = batchEvents(db, rfp_id, batch);
  const held = events.filter((e) => stillHeld(db, e) === "held");
  return { held, others: events.length - held.length };
}

/** The reason gates taken back on a page carry, which Activity shows beside them. */
export const UNMARKED_GATES = "Undo put these gates back as they were.";

/** The press's Undo on Start, Today or Requirements: gate by gate, saying which stay and who changed them. */
export function unrecordSuggestedGates(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const events = batchEvents(db, input.rfp_id, input.batch);
  if (!events.length) return { ok: false, message: "That press is already undone." };
  const by = { principal, undoes_turn: input.batch, reason: UNMARKED_GATES };
  const roster = peopleNames(db);
  const changers: string[] = [];
  let gone = 0;
  let back = 0;
  db.transaction((tx) => {
    for (const e of events) {
      const held = stillHeld(txDb(tx), e);
      if (held === "gone") gone += 1;
      else if (held !== "held") changers.push(held.changedBy ? actorName(held.changedBy, roster) : "");
      else if (reverseSuggestedGate(txDb(tx), e, by).ok) back += 1;
    }
  });
  const stayed = changers.length;
  const named = [...new Set(changers.filter(Boolean))];
  const whom = named.length && named.length === new Set(changers).size ? ` by ${named.join(" and ")}` : "";
  const stays = stayed ? `${stayed} ${stayed === 1 ? "was" : "were"} changed since${whom} and ${stayed === 1 ? (whom ? "stays as they set it" : "stays as it is") : "stay as they were set"}.` : "";
  const goneLine = gone ? `${count(gone, "gate")} ${gone === 1 ? "is" : "are"} gone.` : "";
  if (!back) return { ok: false, message: [stays, goneLine].filter(Boolean).join(" ") || "Nothing is left to put back." };
  return { ok: true, message: [`Took back ${count(back, "gate")}.`, stays, goneLine].filter(Boolean).join(" ") };
}
