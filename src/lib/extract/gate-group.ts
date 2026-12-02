import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { closedRefusal } from "@/lib/draft/draft";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { askedByGate } from "@/lib/review/gate-verdicts";
import { choiceWords } from "./choice-words";
import { headingPaths, inDocumentOrder, REMOVED_STATUS } from "./outline";
import { rowName, rowNamer, type RowName } from "./row-name";

/**
 * D-402. A "Select one" group a person makes one gate. The AI read made each checkbox choice its own gate, so the list
 * asked four questions where the buyer asks one. A person selects the choice rows; the first, in document order, keeps
 * its gate and lists every choice (`choice_requirement_ids`), and each other row's gate is recorded Not a gate, with
 * the reason "A choice in the gate on #247", under the person's name. Nothing is deleted, and the AI read is not changed.
 * The expert names which choice is true (`sme_questions.gate_choices`); the gate passes only when they do.
 * Undo puts the other gates back, until an expert is asked about the one gate.
 */

type Gate = typeof requirement_gates.$inferSelect;
type Row = typeof requirements.$inferSelect;
type Refused = { ok: false; message: string };


/** The reason each other row's gate is recorded Not a gate, word for word: its history, Words and the Not a gate filter say this. */
export const choiceReason = (keptName: string) => `${CHOICE_OF}${keptName}`;
const CHOICE_OF = "A choice in the gate on ";

/** Why a gate cannot change its choices while an expert is asked about it; the same words on screen and in Ask. */
function askedRefusal(name: string, who: string, answered: boolean, undoing: boolean): string {
  if (answered) return undoing ? `${who} already answered this gate. Record a gate decision instead.` : `${who} already answered the gate on ${name}. Record a gate decision on it instead.`;
  return undoing
    ? `This gate is out with ${who}, who is asked about one gate. Wait for the answer, then record a gate decision.`
    : `The gate on ${name} is out with ${who}. Make one gate before you send the gates to an expert.`;
}

export interface OneGatePlan {
  kept: Row;
  /** D-585: the kept row's name, read with the plan, so the sentence and the stored reason name it as the page does. */
  keptName: RowName;
  keptGate: Gate;
  /** The other choice rows, in document order, each with its gate. */
  others: Array<{ row: Row; gate: Gate }>;
}

/** What "Make one gate" would do with these rows, read without writing; the dialog and Ask's card say it before anything changes. */
export function planOneGate(db: Db, input: { rfp_id: string; requirement_ids: readonly string[] }): { ok: true; plan: OneGatePlan } | Refused {
  const ids = [...new Set(input.requirement_ids)];
  if (ids.length < 2) return { ok: false, message: "Select at least two gates to make one gate." };
  if (ids.length > 12) return { ok: false, message: "Select at most 12 choices for one gate." };
  const all = inDocumentOrder(db, input.rfp_id);
  const named = rowNamer(db, input.rfp_id);
  const rows = all.filter((r) => ids.includes(r.requirement_id));
  if (rows.length !== ids.length) return { ok: false, message: "A selected row is no longer on this RFP's requirements. Reload and try again." };
  const gates = new Map(db.select().from(requirement_gates).where(and(eq(requirement_gates.rfp_id, input.rfp_id), inArray(requirement_gates.requirement_id, ids))).all().map((g) => [g.requirement_id, g] as const));
  for (const r of rows) {
    const g = gates.get(r.requirement_id);
    if (!g || g.final_disposition === "not_a_gate") return { ok: false, message: `${named(r)} is not a gate. Select only gates.` };
  }
  const paths = headingPaths(all);
  const under = (r: Row) => paths.get(r.requirement_id)?.at(-1)?.requirement_id ?? null;
  const heading = under(rows[0]!);
  const away = rows.find((r) => under(r) !== heading);
  if (away) return { ok: false, message: `${named(rows[0]!)} and ${named(away)} are under different headings. Select the choices under one heading.` };
  const asked = askedByGate(db, input.rfp_id);
  for (const r of rows) {
    const g = gates.get(r.requirement_id)!;
    if (g.choice_requirement_ids?.length) return { ok: false, message: `${named(r)} is already one gate with choices. Press "Undo: make ${g.choice_requirement_ids.length} gates again" on it first.` };
    if (g.final_disposition !== "unresolved" || g.decided_by) return { ok: false, message: `Someone has decided the gate on ${named(r)}. Record a different decision on it first if it was wrong.` };
    const list = asked.get(g.gate_id);
    if (list?.length) return { ok: false, message: askedRefusal(named(r), list[0]!.name, list.some((a) => a.verdict || a.answered_at), false) };
  }
  const [kept, ...rest] = rows;
  return { ok: true, plan: { kept: kept!, keptName: named(kept!), keptGate: gates.get(kept!.requirement_id)!, others: rest.map((row) => ({ row, gate: gates.get(row.requirement_id)! })) } };
}

/** The dialog's one sentence, and Ask's card: the kept row by number and words, and how many become choices in it. */
export function oneGateSentence(plan: OneGatePlan): string {
  const n = plan.others.length;
  return `The first row, ${plan.keptName} ${choiceWords(plan.kept.requirement_text)}, stays the gate, and the other ${n === 1 ? "row becomes a choice" : `${n} become choices`} in it.`;
}

export type OneGateResult = { ok: true; message: string; gate_id: string; batch: string } | Refused;

/** "Make one gate": one act, under the person's name. */
export function makeOneGate(db: Db, input: { rfp_id: string; requirement_ids: readonly string[]; actor_id: string }): OneGateResult {
  if (!input.actor_id) return { ok: false, message: "Making one gate needs a named person." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const planned = planOneGate(db, input);
  if (!planned.ok) return planned;
  const { kept, keptName, keptGate, others } = planned.plan;
  const choices = [kept.requirement_id, ...others.map((o) => o.row.requirement_id)];
  const batch = randomUUID();
  const reason = choiceReason(keptName);
  const now = new Date().toISOString();
  db.transaction((tx) => {
    const t = txDb(tx);
    t.update(requirement_gates).set({ choice_requirement_ids: choices }).where(eq(requirement_gates.gate_id, keptGate.gate_id)).run();
    recordEvent(t, {
      rfp_id: input.rfp_id,
      event_type: "requirement_gate.choices_set",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id: batch,
      related_object_type: "requirement_gate",
      related_object_id: keptGate.gate_id,
      metadata: { requirement_id: kept.requirement_id, source_label: kept.source_label, before: null, after: choices, others: others.map((o) => o.gate.gate_id) },
    });
    for (const { row, gate } of others) {
      t.update(requirement_gates).set({ final_disposition: "not_a_gate", decided_by: input.actor_id, decided_at: now, decision_notes: reason }).where(eq(requirement_gates.gate_id, gate.gate_id)).run();
      recordEvent(t, {
        rfp_id: input.rfp_id,
        event_type: "requirement_gate.disposition_recorded",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id: batch,
        previous_state: gate.final_disposition,
        new_state: "not_a_gate",
        reason,
        related_object_type: "requirement_gate",
        related_object_id: gate.gate_id,
        metadata: { requirement_id: row.requirement_id, gate_category: gate.gate_category, system_classification: gate.system_classification, choice_of: keptGate.gate_id },
      });
    }
  });
  return { ok: true, message: `One gate on ${keptName}, with ${choices.length} choices.`, gate_id: keptGate.gate_id, batch };
}

/**
 * "Undo: make 4 gates again", and the toast's Undo: the other rows' gates open again as they were, and the kept gate
 * lists no choices. Refused once an expert is asked about the one gate: their answer names one choice of the group.
 * A row whose gate a person has changed since stays as they left it.
 */
export function separateGates(db: Db, input: { rfp_id: string; gate_id: string; actor_id: string }): { ok: boolean; message: string } {
  if (!input.actor_id) return { ok: false, message: "Making the gates again needs a named person." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const g = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, input.gate_id)).get();
  if (!g || g.rfp_id !== input.rfp_id) return { ok: false, message: "That gate is gone. Reload and try again." };
  const choices = g.choice_requirement_ids ?? [];
  if (!choices.length) return { ok: false, message: "This gate has no choices to make into gates again." };
  const kept = db.select().from(requirements).where(eq(requirements.requirement_id, g.requirement_id)).get()!;
  if (g.final_disposition !== "unresolved" || g.decided_by) return { ok: false, message: "Someone has decided this gate. Record a different decision instead." };
  const keptName = rowName(db, kept.requirement_id) ?? "That row";
  const list = askedByGate(db, input.rfp_id).get(g.gate_id);
  if (list?.length) return { ok: false, message: askedRefusal(keptName, list[0]!.name, list.some((a) => a.verdict || a.answered_at), true) };
  const made = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "requirement_gate.choices_set"), eq(workflow_events.related_object_id, g.gate_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const otherRows = choices.filter((id) => id !== g.requirement_id);
  // The gates Make one gate recorded Not a gate, by the ids it recorded, so a row relabelled since is still found.
  // One a person has decided again since (another person, or other notes) stays as they left it.
  const madeGates = ((made?.metadata as { others?: unknown } | null)?.others as string[] | undefined) ?? [];
  const others = madeGates.length
    ? db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, madeGates)).all()
    : otherRows.length
      ? db.select().from(requirement_gates).where(inArray(requirement_gates.requirement_id, otherRows)).all()
      : [];
  const back = others.filter((o) => o.rfp_id === input.rfp_id && o.final_disposition === "not_a_gate" && !!o.decision_notes?.startsWith(CHOICE_OF) && (!madeGates.length || o.decided_by === made!.actor_id));
  const backRows = back.map((o) => o.requirement_id);
  const rows = new Map(db.select({ id: requirements.requirement_id, status: requirements.status }).from(requirements).where(inArray(requirements.requirement_id, backRows.length ? backRows : [""])).all().map((r) => [r.id, r.status] as const));
  const restored = back.filter((o) => rows.has(o.requirement_id) && rows.get(o.requirement_id) !== REMOVED_STATUS);
  const n = restored.length + 1;
  const batch = randomUUID();
  const undid = `Made ${n} gates again.`;
  db.transaction((tx) => {
    const t = txDb(tx);
    t.update(requirement_gates).set({ choice_requirement_ids: null }).where(eq(requirement_gates.gate_id, g.gate_id)).run();
    recordEvent(t, {
      rfp_id: input.rfp_id,
      event_type: "requirement_gate.choices_set",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id: batch,
      reason: undid,
      related_object_type: "requirement_gate",
      related_object_id: g.gate_id,
      metadata: { requirement_id: g.requirement_id, source_label: kept.source_label, before: choices, after: null, ...(made ? { reverses: made.event_id } : {}) },
    });
    for (const o of restored) {
      t.update(requirement_gates).set({ final_disposition: "unresolved", decided_by: null, decided_at: null, decision_notes: null }).where(eq(requirement_gates.gate_id, o.gate_id)).run();
      recordEvent(t, {
        rfp_id: input.rfp_id,
        event_type: "requirement_gate.disposition_recorded",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id: batch,
        previous_state: "not_a_gate",
        new_state: "unresolved",
        reason: undid,
        related_object_type: "requirement_gate",
        related_object_id: o.gate_id,
        metadata: { requirement_id: o.requirement_id, gate_category: o.gate_category, system_classification: o.system_classification, choice_of: g.gate_id },
      });
    }
  });
  return { ok: true, message: n === 1 ? `${keptName} lists no choices now. The other choice rows were changed since, so they stay as they are.` : `${keptName} and its ${n - 1} ${n === 2 ? "choice is" : "choices are"} ${n} gates again.` };
}
