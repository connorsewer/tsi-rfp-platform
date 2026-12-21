import { and, desc, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirement_gates, workflow_events } from "@/lib/domain/schema";
import { reopenWithRow, takeBackWithRow } from "@/lib/people/department-asks";
import { decideGate } from "./gates";

/**
 * D-545 (NB-6). A row that comes off the list (Remove, join, Remove from the list) never waits for its gate: in the
 * same act its gate is recorded as Not a gate and its open department items are taken back, so no count reads a
 * gate on a row that is gone. The removal's event keeps what was there (`GateWithRow`), and Undo or Put back of
 * the removal puts the gate's decision and the items back.
 *
 * Not a gate, not unmarkGate: unmarkGate deletes the gate row, which only fits a gate a person made and nobody
 * decided. A row can come off with a decided gate or one the system suggested, and the gate must come back as it
 * was, so the one writer of a gate's decision (decideGate) records it and keeps the earlier decision on its event.
 */
export interface GateWithRow {
  gate_id: string;
  /** The department items taken back with the row. */
  asks: string[];
}

/** Records the row's gate as Not a gate and takes its department items back. Null when the row has no open gate. */
export function settleGateWithRow(db: Db, input: { requirement_id: string; actor_id: string; correlation_id: string; notes: string }): GateWithRow | null {
  const gate = db
    .select()
    .from(requirement_gates)
    .where(and(eq(requirement_gates.requirement_id, input.requirement_id), ne(requirement_gates.final_disposition, "not_a_gate")))
    .get();
  if (!gate) return null;
  const asks = takeBackWithRow(db, input.requirement_id, input.actor_id);
  const r = decideGate(db, { gate_id: gate.gate_id, final_disposition: "not_a_gate", decided_by: input.actor_id, notes: input.notes, correlation_id: input.correlation_id, with_row: input.requirement_id });
  if (!r.ok) throw new Error(r.error ?? "The gate could not be recorded as Not a gate.");
  return { gate_id: gate.gate_id, asks };
}

/** The gate a removal settled, from its event's metadata, or null. */
export function gateWithRowOf(removal: Pick<WorkflowEventRow, "metadata">): GateWithRow | null {
  const g = (removal.metadata as { gate_with_row?: unknown } | null)?.gate_with_row as Partial<GateWithRow> | undefined;
  return g && typeof g.gate_id === "string" ? { gate_id: g.gate_id, asks: Array.isArray(g.asks) ? g.asks.filter((a): a is string => typeof a === "string") : [] } : null;
}

/**
 * Undo or Put back of a removal: the gate gets back the decision it had before the row came off, under its own decider
 * and time, and the items go back to their departments. Only while the gate's latest decision is still the one the
 * removal recorded: a decision someone made since stays, and so do the items.
 */
export function putBackGateWithRow(db: Db, removal: WorkflowEventRow, actor_id: string): void {
  const g = gateWithRowOf(removal);
  if (!g) return;
  const gate = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, g.gate_id)).get();
  if (!gate || gate.final_disposition !== "not_a_gate") return;
  const last = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, g.gate_id), eq(workflow_events.event_type, "requirement_gate.disposition_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const m = (last?.metadata ?? {}) as { with_row?: unknown; was?: { decided_by: string | null; decided_at: string | null; decision_notes: string | null } };
  if (!last || last.correlation_id !== removal.correlation_id || m.with_row !== removal.related_object_id || !last.previous_state || !m.was) return;
  decideGate(db, {
    gate_id: g.gate_id,
    final_disposition: last.previous_state as typeof gate.final_disposition,
    decided_by: actor_id,
    notes: "The row came back, so its gate did too.",
    correlation_id: removal.correlation_id,
    restore: m.was,
  });
  reopenWithRow(db, g.asks, actor_id);
}
