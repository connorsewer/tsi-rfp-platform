import { and, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, type Reverser } from "@/lib/actions/reverse";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { txDb } from "@/lib/domain/tx";
import { fact_requests, facts_registry, workflow_events } from "@/lib/domain/schema";
import { deleteFact, factDeletePreview } from "./delete";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { ActionPreview } from "@/lib/actions/define";

/** The answer's event type; `fact-home.ts` writes it. Kept here so the two modules do not import each other. */
export const FACT_REQUEST_DECIDED = "fact.request_decided";

/**
 * Undo of an answer to a fact request (D-513): the request opens again. When the answer added a fact (a question or a
 * proposed fact), the fact goes through D-539's delete: Library answers that state it read its figure as not in the
 * registry (D-574), and that delete's own Undo links them again. Certifications is the one fact the delete refuses.
 * A value change comes back through its own event's reverse (`fact.value_changed`), in the same turn.
 * Only while nobody has answered the request again since.
 */

export const FACT_REQUEST_REOPENED = "fact.request_reopened";

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as { request_id?: unknown; decision?: unknown; added_fact_id?: unknown };

const reopenRequest: Reverser = (db, e, by) => {
  const m = meta(e);
  const id = typeof m.request_id === "string" ? m.request_id : null;
  const r = id ? db.select().from(fact_requests).where(eq(fact_requests.request_id, id)).get() : undefined;
  if (!r) return { ok: false, why: "That request is gone." };
  const was = m.decision === "apply" ? "applied" : "dismissed";
  if (r.status !== was || r.decided_by !== e.actor_id) return { ok: false, why: "That request has been answered again since, so it stays as it is." };
  const added = typeof m.added_fact_id === "string" ? m.added_fact_id : null;
  if (added && db.select({ id: facts_registry.fact_id }).from(facts_registry).where(eq(facts_registry.fact_id, added)).get()) {
    const gone = deleteFact(db, by.principal, { fact_id: added });
    if (!gone.ok) return { ok: false, why: gone.message };
  }
  db.update(fact_requests).set({ status: "open", decided_by: null, decided_at: null }).where(eq(fact_requests.request_id, r.request_id)).run();
  appendEvent(db, by.principal, {
    event_type: FACT_REQUEST_REOPENED,
    rfp_id: r.rfp_id,
    reason: by.reason ?? "Undo opened the request again.",
    related_object_type: "fact",
    related_object_id: r.fact_id,
    metadata: { request_id: r.request_id, removed_fact_id: added, ...reverses(e, by) },
  });
  return { ok: true };
};

export const REQUEST_REVERSERS = { [FACT_REQUEST_DECIDED]: reopenRequest } satisfies Record<string, Reverser>;

/** Undo on the answer's toast on Library › Facts: the answer that batch made, taken back. */
const answerOf = (db: Db, batch: string) =>
  db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, FACT_REQUEST_DECIDED), eq(workflow_events.correlation_id, batch)))
    .get() as WorkflowEventRow | undefined;

/** The undo act's card: which request opens again and whether a fact goes. */
export function answerUndoPreview(db: Db, input: { batch: string }): ActionPreview | ActionRefusal {
  const e = answerOf(db, input.batch);
  if (!e) return refuse("invalid_input", "Nothing was answered, so there is nothing to undo.");
  const m = meta(e);
  const r = typeof m.request_id === "string" ? db.select().from(fact_requests).where(eq(fact_requests.request_id, m.request_id)).get() : undefined;
  if (!r || r.status === "open") return refuse("invalid_input", "That request is open already.");
  const added = typeof m.added_fact_id === "string" ? db.select().from(facts_registry).where(eq(facts_registry.fact_id, m.added_fact_id)).get() : undefined;
  const name = r.label ?? added?.label ?? "the request";
  // D-574: answers that state the fact do not stop its removal; the card says what happens to their figure.
  const d = added ? factDeletePreview(db, added.fact_id) : null;
  const stated = d && !d.name_stays ? d.stated_by.length : 0;
  const note = stated ? `. ${stated === 1 ? "1 Library answer states it. Its figure" : `${stated} Library answers state it. Their figure`} will read as not in the registry` : "";
  return {
    says: added ? `Open the question on ${name} again, and remove the fact ${added.label} it added${note}` : `Open ${r.label ? `the question on ${name}` : "the request"} again`,
    shows: { request: name, removes: added?.label ?? null, stated_in_answers: stated },
    versions: { [`fact_requests:${r.request_id}`]: digest(r.status, r.decided_by) },
  };
}

export function undoFactAnswer(db: Db, principal: Principal, input: { batch: string }): { ok: boolean; message: string } {
  const e = answerOf(db, input.batch);
  if (!e) return { ok: false, message: "Nothing was answered, so there is nothing to undo." };
  const r = db.transaction((t) => reopenRequest(txDb(t), e, { principal, undoes_turn: input.batch, reason: "Undo on Library › Facts opened the question again." }));
  return r.ok ? { ok: true, message: "Undone. The question is open again." } : { ok: false, message: r.why };
}
