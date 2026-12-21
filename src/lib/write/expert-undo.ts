import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { recordEvent, type WorkflowEventRow } from "@/lib/domain/events";
import { requirements } from "@/lib/domain/schema";
import { gateFollowsOwner } from "@/lib/extract/gate-mark";
import { rowName } from "@/lib/extract/row-name";

/**
 * D-509. A row's expert choice as one event records it, and its way back for Undo this turn and a page's Undo: each
 * row goes back to what it was while nobody has changed it since. The act is `requirement_expert_set`.
 */

/** A row's stored choice, as an event says it: "person:<id>", "department:<id>", "none", or null while nobody chose. */
export type ExpertState = string | null;

type Stored = Pick<typeof requirements.$inferSelect, "expert_person_id" | "expert_department_id" | "expert_set_by">;

export function expertState(r: Stored): ExpertState {
  if (!r.expert_set_by) return null;
  return r.expert_person_id ? `person:${r.expert_person_id}` : r.expert_department_id ? `department:${r.expert_department_id}` : "none";
}

/** The columns a state writes. Null clears the choice, so the suggestion shows again. */
function columnsOf(state: ExpertState, by: string | null, at: string | null) {
  const at_ = state ? state.indexOf(":") : -1;
  const kind = state ? (at_ < 0 ? state : state.slice(0, at_)) : null;
  const id = state && at_ >= 0 ? state.slice(at_ + 1) : undefined;
  return {
    expert_person_id: kind === "person" ? (id ?? null) : null,
    expert_department_id: kind === "department" ? (id ?? null) : null,
    expert_set_by: state ? by : null,
    expert_set_at: state ? at : null,
  };
}

/** "person:<id>" or "department:<id>": the row goes to someone, so an instruction becomes a gate they confirm (D-209). */
const routedTo = (state: ExpertState) => (state && state !== "none" ? state : null);

/** One row's expert, written with its event; `reversing` marks Undo's own change. */
export function setExpert(db: Db, principal: Principal, r: typeof requirements.$inferSelect, state: ExpertState, at: string, reversing: Record<string, unknown> | null = null) {
  db.update(requirements).set(columnsOf(state, principal.actor_id, at)).where(eq(requirements.requirement_id, r.requirement_id)).run();
  appendEvent(db, principal, {
    rfp_id: r.rfp_id,
    event_type: "requirement.expert_set",
    previous_state: expertState(r),
    new_state: state,
    reason: reversing ? UNDID : null,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { source_label: r.source_label, ...(reversing ?? {}) },
  });
  gateFollowsOwner(db, r, routedTo(state), { actor_id: principal.actor_id, correlation_id: principal.correlation_id, actor_type: principal.via === "mcp" ? "integration" : "user" });
}

/**
 * The same write for a send that names its expert as it goes (Send to an expert gives an instruction to the person asked,
 * D-209), outside an act's turn: its own correlation id, so the send's record shows it.
 */
export function writeExpertFor(db: Db, r: typeof requirements.$inferSelect, state: ExpertState, ctx: { actor_id: string; correlation_id: string; reason: string | null }) {
  db.update(requirements).set(columnsOf(state, ctx.actor_id, new Date().toISOString())).where(eq(requirements.requirement_id, r.requirement_id)).run();
  recordEvent(db, {
    correlation_id: ctx.correlation_id,
    rfp_id: r.rfp_id,
    event_type: "requirement.expert_set",
    actor_type: "user",
    actor_id: ctx.actor_id,
    previous_state: expertState(r),
    new_state: state,
    reason: ctx.reason,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { source_label: r.source_label },
  });
  gateFollowsOwner(db, r, routedTo(state), { actor_id: ctx.actor_id, correlation_id: ctx.correlation_id });
}

/** A row's expert goes back to what it was, while nobody has changed it since. */
const reverseExpert: Reverser = (db, e: WorkflowEventRow, by) => {
  const r = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  if (!r) return { ok: false, why: `${String((e.metadata as { source_label?: unknown } | null)?.source_label ?? "That requirement")} is no longer on the list, so there is nothing to put back.` };
  if (expertState(r) !== (e.new_state ?? null)) return { ok: false, why: `${rowName(db, r.requirement_id)} has a different expert since, so it stays as it is now.` };
  setExpert(db, by.principal, r, e.previous_state ?? null, new Date().toISOString(), reverses(e, by));
  return { ok: true };
};

export const EXPERT_REVERSERS = { "requirement.expert_set": reverseExpert } satisfies Record<string, Reverser>;
