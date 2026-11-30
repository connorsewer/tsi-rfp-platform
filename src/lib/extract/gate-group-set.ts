import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, type Reverser } from "@/lib/actions/reverse";
import { closedRefusal } from "@/lib/draft/draft";
import type { Db } from "@/lib/domain/db";
import { recordEvent, type WorkflowEventRow } from "@/lib/domain/events";
import { departments, requirement_gates, requirements } from "@/lib/domain/schema";
import { txDb, type Tx } from "@/lib/domain/tx";

/**
 * D-584. A gate's group: one department on People, chosen by a person. Only a person's choice is stored
 * (`requirement_gates.department_id`); a gate nobody chose for shows Signet's suggestion (`suggestedGroup` in
 * ./expert-groups), always marked suggested. Signet never writes the field, so a category or Expert change never moves
 * a chosen group. Never blocks a bid (D-545): a gate with no group is decided, sent and exported like any other.
 */

type Writer = Db | Tx;
type Gate = typeof requirement_gates.$inferSelect;
export type GroupSetResult = { ok: true; message: string; changed: number; batch: string } | { ok: false; message: string };

/** An active department a person can choose, or why not. */
export function choosableDepartment(db: Writer, department_id: string): { department_id: string; name: string } | string {
  const d = db.select().from(departments).where(eq(departments.department_id, department_id)).get();
  if (!d) return "That group is not on People. Reload and choose again.";
  if (d.archived_at) return `${d.name} is archived on People. Choose another group.`;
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
 * "Change group" for one or many gates: each gate's group becomes the department, under the person's name, in one
 * batch with one Undo. A gate already in that group is left alone and not counted. `department_id` null clears a
 * person's choice, so the gate shows Signet's suggestion again.
 */
export function setGateGroups(db: Db, input: { rfp_id: string; gate_ids: readonly string[]; department_id: string | null; actor_id: string }): GroupSetResult {
  if (!input.actor_id) return { ok: false, message: "Choosing a group needs a named person." };
  const ids = [...new Set(input.gate_ids)];
  if (!ids.length) return { ok: false, message: "Select at least one gate." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const dept = input.department_id ? choosableDepartment(db, input.department_id) : null;
  if (typeof dept === "string") return { ok: false, message: dept };
  const gates = db.select().from(requirement_gates).where(and(eq(requirement_gates.rfp_id, input.rfp_id), inArray(requirement_gates.gate_id, ids))).all();
  if (gates.length !== ids.length) return { ok: false, message: "A selected gate is no longer on this RFP. Reload and try again." };
  const live = new Set(
    db
      .select({ id: requirements.requirement_id })
      .from(requirements)
      .where(inArray(requirements.requirement_id, gates.map((g) => g.requirement_id)))
      .all()
      .map((r) => r.id),
  );
  const change = gates.filter((g) => live.has(g.requirement_id) && g.final_disposition !== "not_a_gate" && (g.department_id ?? null) !== (dept?.department_id ?? null));
  const batch = randomUUID();
  if (change.length)
    db.transaction((tx) => {
      for (const g of change) writeGateGroup(txDb(tx), g, dept?.department_id ?? null, { actor_id: input.actor_id, correlation_id: batch });
    });
  const n = change.length;
  const gatesWord = (k: number) => `${k} ${k === 1 ? "gate" : "gates"}`;
  const same = ids.length - n;
  const message = !dept
    ? `${gatesWord(n)} back to Signet's suggestion.`
    : n === 0
      ? `${ids.length === 1 ? "The gate is" : `All ${ids.length} gates are`} in ${dept.name} already.`
      : `Group ${dept.name} for ${gatesWord(n)}.${same ? ` ${same} ${same === 1 ? "was" : "were"} in ${dept.name} already.` : ""}`;
  return { ok: true, message, changed: n, batch };
}

/** Gates whose group a person chose, for Read again: a row someone chose a group on is a row someone worked on. */
export function groupChosenRows(db: Db, rfp_id: string): string[] {
  return db
    .select({ req: requirement_gates.requirement_id, by: requirement_gates.department_set_by })
    .from(requirement_gates)
    .where(eq(requirement_gates.rfp_id, rfp_id))
    .all()
    .filter((g) => !!g.by)
    .map((g) => g.req);
}

/** Active departments a gate's group can be, in People's order. */
export function groupChoices(db: Db): Array<{ department_id: string; key: string | null; name: string }> {
  return db.select({ department_id: departments.department_id, key: departments.key, name: departments.name, sort: departments.sort }).from(departments).where(isNull(departments.archived_at)).all()
    .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))
    .map(({ sort: _s, ...d }) => d);
}

type Side = { department_id: string | null; department_set_by: string | null; department_set_at: string | null };
const sides = (e: WorkflowEventRow) => (e.metadata ?? {}) as { before?: Side; after?: Side; requirement_id?: string };

/** A group a person set goes back to what it was, while the gate still has the group the event gave it. */
export const reverseGateGroup: Reverser = (db, e, by) => {
  const { before, after, requirement_id } = sides(e);
  const g = e.related_object_id ? db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, e.related_object_id)).get() : undefined;
  if (!g) return { ok: false, why: "That gate is gone, so there is nothing to put back." };
  if (!before || !after || (g.department_id ?? null) !== (after.department_id ?? null)) return { ok: false, why: "That gate's group has changed since, so it stays as it is now." };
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
