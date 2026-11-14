import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import { closedRefusal } from "@/lib/draft/draft";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { recordEvent, type WorkflowEventRow } from "@/lib/domain/events";
import { department_asks, departments, requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";
import { openProposalsByGate } from "@/lib/facts/propose";
import { lowerLabel } from "@/lib/rfp/labels";
import { REQUIREMENT_CATEGORIES } from "./details";
import { GATEABLE_KINDS, NOT_GATEABLE } from "./gateable";
import { REMOVED_STATUS } from "./outline";

/**
 * D-209. A gate a person makes. The system's gate check (`./gates`) only reads mandatory rows in a few
 * categories; a person can make any question, instruction or (D-284) boilerplate a gate, and an instruction routed to someone in
 * Triage (D-205, the owner who confirms TSI can comply) becomes one by itself. Either way the gate starts
 * open (`unresolved`) with no suggestion, and is decided through the same gate form as any other
 * (`decideGate`). A gate a person made and nobody has decided can be taken off again; a gate the system
 * suggested is settled by recording it as not a gate, with a reason. D-240: Make a gate on a row whose gate
 * was recorded Not a gate opens that gate again, the one write here that touches a disposition: it clears
 * the decision back to open, and the event keeps what was decided.
 */

type Gate = typeof requirement_gates.$inferSelect;
type Requirement = typeof requirements.$inferSelect;
type Writer = Db | Tx;

export interface GateMarkResult {
  ok: boolean;
  message: string;
  gate_id?: string;
  /** D-240: the row's gate had been recorded Not a gate, and this opened it again instead of making a new one. */
  reopened?: boolean;
}

/** How a person made it: from the row ("Make this a gate"), or by routing an instruction to an owner. */
export type MadeVia = "row" | "owner";

/** Why the routing's gate came off with its owner: that removal says nothing about whether the words are a gate. */
export const OWNER_CLEARED = "Its owner was cleared.";

/** What a person-made gate says where the system's would give its reasons. */
export const PERSON_MADE_RATIONALE = "A person made this a gate. The system did not suggest it.";


const named = (r: Pick<Requirement, "source_label" | "ordinal">) => r.source_label ?? `#${r.ordinal + 1}`;

const rowOn = (db: Writer, rfp_id: string, id: string) => {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, id)).get();
  return r && r.rfp_id === rfp_id && r.status !== REMOVED_STATUS ? r : undefined;
};
const gateOf = (db: Writer, requirement_id: string) => db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, requirement_id)).get();
const gateOn = (db: Writer, rfp_id: string, gate_id: string) => {
  const g = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, gate_id)).get();
  return g && g.rfp_id === rfp_id ? g : undefined;
};

const isCategory = (c: string) => (REQUIREMENT_CATEGORIES as readonly string[]).includes(c);

/** Who made each person-made gate on the RFP, and how, from its `requirement_gate.added` event. */
export function madeByPerson(db: Db, rfp_id: string): Map<string, { by: string; at: string; via: MadeVia }> {
  const events = db
    .select({ id: workflow_events.related_object_id, by: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement_gate.added")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const live = new Set(
    db
      .select({ id: requirement_gates.gate_id })
      .from(requirement_gates)
      .where(eq(requirement_gates.rfp_id, rfp_id))
      .all()
      .map((g) => g.id),
  );
  const out = new Map<string, { by: string; at: string; via: MadeVia }>();
  for (const e of events) {
    // The person who made it, not one whose Undo put it back, nor one who opened a gate recorded Not a gate again (D-240).
    if (!e.id || !live.has(e.id) || out.has(e.id) || (e.metadata as { reopened?: unknown } | null)?.reopened) continue;
    const via = (e.metadata as { via_gate?: unknown } | null)?.via_gate === "owner" ? "owner" : "row";
    out.set(e.id, { by: e.by, at: e.at, via });
  }
  return out;
}

/** Whether a gate can be taken off: one a person made, still undecided, with no fact waiting on it. */
export function removable(db: Writer, g: Gate): string | null {
  if (g.ai_run_id) return "The system suggested this gate. Record it as Not a gate, with your reason, instead.";
  const made = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "requirement_gate.added"), eq(workflow_events.related_object_id, g.gate_id)))
    .get();
  if (!made) return "The system suggested this gate. Record it as Not a gate, with your reason, instead.";
  if (g.final_disposition !== "unresolved" || g.decided_by) return "Someone has decided this gate, so it stays. Record a different decision instead.";
  // D-409: a gate with a department is that department's to answer first.
  const withDept = db
    .select({ name: departments.name })
    .from(department_asks)
    .innerJoin(departments, eq(departments.department_id, department_asks.department_id))
    .where(and(eq(department_asks.requirement_id, g.requirement_id), eq(department_asks.state, "open")))
    .get();
  if (withDept) return `It is with ${withDept.name}, so it stays. Take it back from ${withDept.name} first.`;
  if (openProposalsByGate(db as Db, g.rfp_id).has(g.gate_id)) return "A fact proposed on this gate is waiting for a super admin, so it stays until a super admin decides the fact.";
  return null;
}

/** Null when a person can change the gate's category; otherwise why not. A decision or an open fact proposal was made on the category it has. */
export function categoryLocked(db: Writer, g: Gate): string | null {
  if (g.final_disposition !== "unresolved" || g.decided_by) return "Someone has decided this gate, so its category stays. Record a different decision first if it was wrong.";
  if (openProposalsByGate(db as Db, g.rfp_id).has(g.gate_id)) return "A fact proposed on this gate is waiting for a super admin, so its category stays until a super admin decides the fact.";
  return null;
}

/** Writes the gate row and its event. The caller has checked the row can take one. */
function insertGate(db: Writer, r: Requirement, gate_category: string, ctx: { actor_id: string; correlation_id: string; via: MadeVia; actor_type?: "user" | "integration" }): Gate {
  const gate = db
    .insert(requirement_gates)
    .values({
      rfp_id: r.rfp_id,
      requirement_id: r.requirement_id,
      gate_category,
      system_classification: "unresolved",
      system_rationale: PERSON_MADE_RATIONALE,
      confidence: 0,
      final_disposition: "unresolved",
    })
    .returning()
    .get();
  recordEvent(db, {
    rfp_id: r.rfp_id,
    event_type: "requirement_gate.added",
    actor_type: ctx.actor_type ?? "user",
    actor_id: ctx.actor_id,
    correlation_id: ctx.correlation_id,
    new_state: "unresolved",
    related_object_type: "requirement_gate",
    related_object_id: gate.gate_id,
    metadata: { requirement_id: r.requirement_id, source_label: r.source_label, gate_category, via_gate: ctx.via, gate },
  });
  return gate;
}

/** The category a new gate takes: the one picked, else the row's own. */
function categoryFor(r: Requirement, picked: string | null | undefined): string | null {
  const c = picked?.trim() || r.category;
  return c === r.category || isCategory(c) ? c : null;
}

/** "Make this a gate", on a question, an instruction or boilerplate (D-284), keeping the row's kind. */
export function markGate(db: Db, input: { rfp_id: string; requirement_id: string; gate_category?: string | null; actor_id: string }): GateMarkResult {
  if (!input.actor_id) return { ok: false, message: "Making a gate needs a named person." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const r = rowOn(db, input.rfp_id, input.requirement_id);
  if (!r) return { ok: false, message: "That requirement is gone. Reload and try again." };
  if (!GATEABLE_KINDS.includes(r.kind)) return { ok: false, message: NOT_GATEABLE };
  const had = gateOf(db, r.requirement_id);
  if (had) {
    if (had.final_disposition === "not_a_gate") return reopenGate(db, r, had, input.gate_category, input.actor_id);
    return { ok: false, message: `${named(r)} is already a gate. Record its decision on the gate.` };
  }
  const category = categoryFor(r, input.gate_category);
  if (!category) return { ok: false, message: "Choose a category from the list." };
  const gate = insertGate(db, r, category, { actor_id: input.actor_id, correlation_id: randomUUID(), via: "row" });
  return { ok: true, message: `${named(r)} is a gate now, waiting on a decision.`, gate_id: gate.gate_id };
}

/** The category a reopened gate takes: the one picked, else the gate's own. */
function reopenCategory(g: Gate, picked: string | null | undefined): string | null {
  const c = picked?.trim() || g.gate_category;
  return c === g.gate_category || isCategory(c) ? c : null;
}

/**
 * D-240: a gate recorded Not a gate, open again. The decision is cleared so the gate waits on a disposition
 * (and can go to an expert) as a new one would; the event keeps the gate as it was, for the record and for Undo.
 */
function reopenGate(db: Db, r: Requirement, g: Gate, picked: string | null | undefined, actor_id: string): GateMarkResult {
  const category = reopenCategory(g, picked);
  if (!category) return { ok: false, message: "Choose a category from the list." };
  db.update(requirement_gates).set({ gate_category: category, final_disposition: "unresolved", decided_by: null, decided_at: null, decision_notes: null }).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  recordEvent(db, {
    rfp_id: r.rfp_id,
    event_type: "requirement_gate.added",
    actor_type: "user",
    actor_id,
    correlation_id: randomUUID(),
    previous_state: g.final_disposition,
    new_state: "unresolved",
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: r.requirement_id, source_label: r.source_label, gate_category: category, via_gate: "row", reopened: g },
  });
  return { ok: true, message: `${named(r)} is a gate again, waiting on a decision.`, gate_id: g.gate_id, reopened: true };
}

/** Takes a gate a person made off again, while nobody has decided it. The record keeps both events. */
export function unmarkGate(db: Writer, input: { rfp_id: string; gate_id: string; actor_id: string; correlation_id?: string; actor_type?: "user" | "integration"; reason?: string | null }): GateMarkResult {
  if (!input.actor_id) return { ok: false, message: "Taking a gate off needs a named person." };
  const g = gateOn(db, input.rfp_id, input.gate_id);
  if (!g) return { ok: false, message: "That gate is gone. Reload and try again." };
  const why = removable(db, g);
  if (why) return { ok: false, message: why };
  const r = rowOn(db, input.rfp_id, g.requirement_id);
  db.delete(requirement_gates).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  recordEvent(db, {
    rfp_id: g.rfp_id,
    event_type: "requirement_gate.removed",
    actor_type: input.actor_type ?? "user",
    actor_id: input.actor_id,
    correlation_id: input.correlation_id ?? randomUUID(),
    previous_state: g.final_disposition,
    reason: input.reason?.trim() || null,
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: g.requirement_id, source_label: r?.source_label ?? null, gate_category: g.gate_category, gate: g },
  });
  return { ok: true, message: `${r ? named(r) : "That requirement"} is off the gates.`, gate_id: g.gate_id };
}

/** A gate's category, the system's or a person's, changed by a person. */
export function setGateCategory(db: Db, input: { rfp_id: string; gate_id: string; gate_category: string; actor_id: string }): GateMarkResult {
  if (!input.actor_id) return { ok: false, message: "Changing a gate's category needs a named person." };
  const g = gateOn(db, input.rfp_id, input.gate_id);
  if (!g) return { ok: false, message: "That gate is gone. Reload and try again." };
  const category = input.gate_category.trim();
  if (!isCategory(category)) return { ok: false, message: "Choose a category from the list." };
  const locked = categoryLocked(db, g);
  if (locked) return { ok: false, message: locked };
  if (category === g.gate_category) return { ok: false, message: `Nothing changed: the gate is already in ${lowerLabel(category)}.` };
  db.update(requirement_gates).set({ gate_category: category }).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  recordEvent(db, {
    rfp_id: g.rfp_id,
    event_type: "requirement_gate.category_changed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: g.gate_category,
    new_state: category,
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: g.requirement_id, before: g.gate_category, after: category },
  });
  return { ok: true, message: `The gate's category is now ${lowerLabel(category)}.`, gate_id: g.gate_id };
}

/**
 * D-209 on D-205: an instruction routed to someone becomes a gate that person confirms, under the same
 * correlation as the owner change; clearing the owner takes off a gate the routing made while nobody has
 * decided it. A gate already on the row, the system's or a person's, is left as it is.
 */
export function gateFollowsOwner(db: Writer, row: Pick<Requirement, "requirement_id" | "rfp_id" | "kind">, owner_id: string | null, ctx: { actor_id: string; correlation_id: string; actor_type?: "user" | "integration" }): void {
  if (row.kind !== "instruction") return;
  const g = gateOf(db, row.requirement_id);
  if (owner_id) {
    if (g) return;
    const r = rowOn(db, row.rfp_id, row.requirement_id);
    if (r) insertGate(db, r, r.category, { ...ctx, via: "owner" });
    return;
  }
  if (!g) return;
  const made = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "requirement_gate.added"), eq(workflow_events.related_object_id, g.gate_id)))
    .all();
  if (!made.some((e) => (e.metadata as { via_gate?: unknown } | null)?.via_gate === "owner")) return;
  if (!removable(db, g)) unmarkGate(db, { rfp_id: row.rfp_id, gate_id: g.gate_id, actor_id: ctx.actor_id, correlation_id: ctx.correlation_id, actor_type: ctx.actor_type, reason: OWNER_CLEARED });
}

/** Person-made gates on rows, for Read again: a row someone made a gate is a row someone worked on. */
export function personGatedRows(db: Db, rfp_id: string): string[] {
  const gates = db.select({ id: requirement_gates.gate_id, req: requirement_gates.requirement_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all();
  if (!gates.length) return [];
  const made = new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement_gate.added"), inArray(workflow_events.related_object_id, gates.map((g) => g.id))))
      .all()
      .map((e) => e.id),
  );
  return gates.filter((g) => made.has(g.id)).map((g) => g.req);
}

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const stays = { ok: false as const, why: "That gate has changed since, so it stays as it is now." };

/** A gate Ask made comes off while it is still open, undecided and as it was made. One Ask opened again goes back to Not a gate. */
const reverseGateAdded: Reverser = (db, e, by) => {
  const g = e.related_object_id ? db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, e.related_object_id)).get() : undefined;
  if (!g) return { ok: false, why: "That gate is already off, so there is nothing to take back." };
  if (g.final_disposition !== "unresolved" || g.decided_by || g.gate_category !== meta(e).gate_category) return stays;
  const was = meta(e).reopened as Gate | undefined;
  if (was) {
    db.update(requirement_gates)
      .set({ gate_category: was.gate_category, final_disposition: was.final_disposition, decided_by: was.decided_by, decided_at: was.decided_at, decision_notes: was.decision_notes })
      .where(eq(requirement_gates.gate_id, g.gate_id))
      .run();
    appendEvent(db, by.principal, {
      rfp_id: e.rfp_id,
      event_type: "requirement_gate.disposition_recorded",
      previous_state: g.final_disposition,
      new_state: was.final_disposition,
      reason: UNDID,
      related_object_type: "requirement_gate",
      related_object_id: g.gate_id,
      metadata: { requirement_id: g.requirement_id, gate_category: was.gate_category, ...reverses(e, by) },
    });
    return { ok: true };
  }
  db.delete(requirement_gates).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement_gate.removed",
    previous_state: g.final_disposition,
    reason: UNDID,
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: g.requirement_id, gate_category: g.gate_category, gate: g, ...reverses(e, by) },
  });
  return { ok: true };
};

/** A gate Ask took off goes back as it was, while its row is still there and has no other gate. */
const reverseGateRemoved: Reverser = (db, e, by) => {
  const g = meta(e).gate as Gate | undefined;
  if (!g) return { ok: false, why: "The record does not say what that gate was, so it stays off." };
  const row = db.select().from(requirements).where(eq(requirements.requirement_id, g.requirement_id)).get();
  if (!row || row.status === REMOVED_STATUS) return { ok: false, why: "Its requirement is no longer on the list, so the gate stays off." };
  if (gateOf(db, g.requirement_id)) return stays;
  db.insert(requirement_gates).values(g).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement_gate.added",
    new_state: g.final_disposition,
    reason: UNDID,
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: g.requirement_id, gate_category: g.gate_category, gate: g, ...reverses(e, by) },
  });
  return { ok: true };
};

/** A category Ask changed goes back while the gate still has the one it was given. */
const reverseGateCategory: Reverser = (db, e, by) => {
  const m = meta(e);
  const g = e.related_object_id ? db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, e.related_object_id)).get() : undefined;
  if (!g) return { ok: false, why: "That gate is gone, so there is nothing to put back." };
  if (typeof m.before !== "string" || g.gate_category !== m.after) return stays;
  db.update(requirement_gates).set({ gate_category: m.before }).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement_gate.category_changed",
    previous_state: g.gate_category,
    new_state: m.before,
    reason: UNDID,
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: g.requirement_id, before: g.gate_category, after: m.before, ...reverses(e, by) },
  });
  return { ok: true };
};

/** Each gate event Undo this turn can reverse, by type. */
export const GATE_REVERSERS = {
  "requirement_gate.added": reverseGateAdded,
  "requirement_gate.removed": reverseGateRemoved,
  "requirement_gate.category_changed": reverseGateCategory,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
