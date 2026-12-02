import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { alreadyReversed, reverses, type Reverser } from "@/lib/actions/reverse";
import { closedRefusal } from "@/lib/draft/draft";
import type { Db } from "@/lib/domain/db";
import { recordEvent, type WorkflowEventRow } from "@/lib/domain/events";
import { departments, requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { txDb, type Tx } from "@/lib/domain/tx";
import { REMOVED_STATUS } from "./outline";

/**
 * D-584. A gate's group: one department on People, chosen by a person. Only a person's choice is stored
 * (`requirement_gates.department_id`); a gate nobody chose for shows Signet's suggestion (`suggestedGroup` in
 * ./expert-groups), always marked suggested. Signet never writes the field, so a category or Expert change never moves
 * a chosen group. Never blocks a bid (D-545): a gate with no group is decided, sent and exported like any other.
 */

type Writer = Db | Tx;
type Gate = typeof requirement_gates.$inferSelect;
/** The prefix of a Change department press's batch id, so the toast's Undo takes back only such a press. */
const GROUP_BATCH = "gate-group";

export type GroupSetResult = { ok: true; message: string; changed: number; batch: string } | { ok: false; message: string };

/** An active department a person can choose, or why not. */
export function choosableDepartment(db: Writer, department_id: string): { department_id: string; name: string } | string {
  const d = db.select().from(departments).where(eq(departments.department_id, department_id)).get();
  if (!d) return "That department is not on People. Reload and choose again.";
  if (d.archived_at) return `${d.name} is archived on People. Choose another department.`;
  return { department_id: d.department_id, name: d.name };
}

/** Writes one gate's group under the person's name, with the event Undo reads. The caller checked the department. */
export function writeGateGroup(db: Writer, g: Gate, department_id: string | null, ctx: { actor_id: string; correlation_id: string; actor_type?: "user" | "integration" }): void {
  const at = new Date().toISOString();
  const after = department_id ? { department_id, department_set_by: ctx.actor_id, department_set_at: at } : { department_id: null, department_set_by: null, department_set_at: null };
  db.update(requirement_gates).set(after).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  recordEvent(db, {
    rfp_id: g.rfp_id,
    event_type: "requirement_gate.group_set",
    actor_type: ctx.actor_type ?? "user",
    actor_id: ctx.actor_id,
    correlation_id: ctx.correlation_id,
    previous_state: g.department_id,
    new_state: department_id,
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: {
      requirement_id: g.requirement_id,
      before: { department_id: g.department_id, department_set_by: g.department_set_by, department_set_at: g.department_set_at },
      after,
    },
  });
}

/**
 * "Change department" for one or many gates: each gate's group becomes the department, under the person's name, in one
 * batch with one Undo. A gate already in that group is left alone and not counted. `department_id` null clears a
 * person's choice, so the gate shows Signet's suggestion again.
 */
export function setGateGroups(db: Db, input: { rfp_id: string; gate_ids: readonly string[]; department_id: string | null; actor_id: string }): GroupSetResult {
  if (!input.actor_id) return { ok: false, message: "Choosing a department needs a named person." };
  const ids = [...new Set(input.gate_ids)];
  if (!ids.length) return { ok: false, message: "Select at least one gate." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const dept = input.department_id ? choosableDepartment(db, input.department_id) : null;
  if (typeof dept === "string") return { ok: false, message: dept };
  const gates = db.select().from(requirement_gates).where(and(eq(requirement_gates.rfp_id, input.rfp_id), inArray(requirement_gates.gate_id, ids))).all();
  if (gates.length !== ids.length) return { ok: false, message: "A selected gate is no longer on this RFP. Reload and try again." };
  // A gate on a removed row, or one recorded Not a gate, is left alone; only a gate already in the group counts as "already".
  const live = new Set(
    db
      .select({ id: requirements.requirement_id, status: requirements.status })
      .from(requirements)
      .where(inArray(requirements.requirement_id, gates.map((g) => g.requirement_id)))
      .all()
      .filter((r) => r.status !== REMOVED_STATUS)
      .map((r) => r.id),
  );
  const open = gates.filter((g) => live.has(g.requirement_id) && g.final_disposition !== "not_a_gate");
  const change = open.filter((g) => (g.department_id ?? null) !== (dept?.department_id ?? null));
  const batch = `${GROUP_BATCH}-${randomUUID()}`;
  if (change.length)
    db.transaction((tx) => {
      for (const g of change) writeGateGroup(txDb(tx), g, dept?.department_id ?? null, { actor_id: input.actor_id, correlation_id: batch });
    });
  const n = change.length;
  const gatesWord = (k: number) => `${k} ${k === 1 ? "gate" : "gates"}`;
  const same = open.length - n;
  const skipped = ids.length - open.length;
  const skippedWords = skipped ? ` ${skipped} ${skipped === 1 ? "was" : "were"} left as ${skipped === 1 ? "it was" : "they were"}: removed, or recorded Not a gate.` : "";
  const message = !dept
    ? `${gatesWord(n)} back to Signet's suggestion.`
    : n === 0
      ? same
        ? `${same === 1 ? "The gate is" : `All ${same} gates are`} in ${dept.name} already.`
        : "No gate changed."
      : `Department ${dept.name} for ${gatesWord(n)}.${same ? ` ${same} ${same === 1 ? "was" : "were"} in ${dept.name} already.` : ""}`;
  return { ok: true, message: message + skippedWords, changed: n, batch };
}

type Side = { department_id: string | null; department_set_by: string | null; department_set_at: string | null };
const sides = (e: WorkflowEventRow) => (e.metadata ?? {}) as { before?: Side; after?: Side; requirement_id?: string };

/** A group a person set goes back to what it was, while the gate still has the group the event gave it. */
export const reverseGateGroup: Reverser = (db, e, by) => {
  const { before, after, requirement_id } = sides(e);
  const g = e.related_object_id ? db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, e.related_object_id)).get() : undefined;
  if (!g) return { ok: false, why: "That gate is gone, so there is nothing to put back." };
  if (!before || !after || (g.department_id ?? null) !== (after.department_id ?? null)) return { ok: false, why: "That gate's department has changed since, so it stays as it is now." };
  db.update(requirement_gates).set(before).where(eq(requirement_gates.gate_id, g.gate_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement_gate.group_set",
    previous_state: g.department_id,
    new_state: before.department_id,
    reason: by.reason ?? "Undo this turn in Ask put this back.",
    related_object_type: "requirement_gate",
    related_object_id: g.gate_id,
    metadata: { requirement_id: requirement_id ?? g.requirement_id, before: after, after: before, ...reverses(e, by) },
  });
  return { ok: true };
};

/**
 * The page's Undo on Change department's toast: each gate of the press goes back through its own event, so who chose the
 * group before, and when, comes back too. A gate whose group changed since stays as it is now; the rest still go back.
 */
export function undoGateGroups(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: true; message: string } | { ok: false; message: string } {
  if (!input.batch.startsWith(`${GROUP_BATCH}-`)) return { ok: false, message: "That is not a Change department press. Undo it where it was made." };
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch), eq(workflow_events.event_type, "requirement_gate.group_set")))
    .orderBy(sql`${workflow_events.sequence} desc`)
    .all()
    .filter((e) => !alreadyReversed(db, input.rfp_id, e.event_id));
  if (!events.length) return { ok: false, message: "Those departments are already back as they were." };
  let back = 0;
  let why = "";
  db.transaction((tx) => {
    for (const e of events) {
      const r = reverseGateGroup(txDb(tx), e, { principal, undoes_turn: input.batch, reason: "Undo on the Change department press put this back." });
      if (r.ok) back++;
      else why ||= r.why;
    }
  });
  if (!back) return { ok: false, message: why || "Those departments were changed since, so they stay as they are now." };
  const kept = events.length - back;
  const got = (k: number) => (k === 1 ? "1 gate has its department back." : `${k} gates have their departments back.`);
  const stay = (k: number) => (k === 1 ? "1 gate changed since, so it stays as it is now." : `${k} gates changed since, so they stay as they are now.`);
  return { ok: true, message: kept ? `${got(back)} ${stay(kept)}` : back === 1 ? "The gate's department is back." : got(back) };
}
