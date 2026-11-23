import { and, desc, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import type { CrmBefore } from "./close";
import { isClosed } from "./lifecycle";
import { recordCrmLink } from "./zoho-import";

/**
 * D-568. Undo for closing an RFP by hand and for reopening it, so Ask and an agent's key run both as acts
 * Undo takes back. Each move is the RFP's `rfp.state_changed` with `by_hand`; its reverse moves the RFP
 * back while the move is still the newest one on the RFP, so a stage someone reached since is never
 * written over. A duplicate close that moved the CRM link (D-144) moves it back, with the kept RFP's
 * fields the CRM filled in, while each still reads as the close left it. A close that replaced a CRM
 * record the CRM had deleted (D-348) stays: that record's stored copy is gone, and Reopen is the way back.
 */

type Meta = { by_hand?: boolean; close_reason?: string; reopened?: boolean; reverses?: string; duplicate_of?: string; crm_moved?: boolean; crm_replaced?: string; crm_before?: CrmBefore };
const metaOf = (e: Pick<WorkflowEventRow, "metadata">) => (e.metadata ?? {}) as Meta;

/** A close or reopen a person or an act made by hand, and not a reverse of one. */
const handMove = (e: Pick<WorkflowEventRow, "event_type" | "metadata">) => {
  const m = metaOf(e);
  return e.event_type === "rfp.state_changed" && m.by_hand === true && !m.reverses && (typeof m.close_reason === "string" || m.reopened === true);
};

/**
 * Whether these events are the hand close that put the RFP in the state it is in now. Undo leaves every
 * change on a closed RFP (`undo-core`), except this one: taking the close back is what opens it.
 */
export function undoesItsOwnClose(events: readonly Pick<WorkflowEventRow, "event_type" | "metadata" | "new_state">[], state: string | null | undefined): boolean {
  return events.some((e) => handMove(e) && typeof metaOf(e).close_reason === "string" && e.new_state === state);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Moves the CRM link a duplicate close moved back to the copy, or says why it stays. Null when it went back. */
function crmBack(db: Db, copy_id: string, m: Meta, actor_id: string): string | null {
  if (!m.crm_moved || !m.duplicate_of) return null;
  if (m.crm_replaced) return "The kept RFP's old CRM record was deleted in the CRM, so the link stays with it. Reopen this RFP from its page if it closed by mistake.";
  const before = m.crm_before;
  if (!before) return "The record does not say where the CRM link was, so it stays with the kept RFP. Reopen this RFP from its page if it closed by mistake.";
  const keep = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, m.duplicate_of)).get();
  const copy = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, copy_id)).get();
  const record = keep?.zoho_rfp_record_id;
  if (!keep || !copy || !record || copy.zoho_rfp_record_id) return "The CRM link has moved since, so it stays where it is now. Reopen this RFP from its page if it closed by mistake.";
  // Each filled field goes back to blank only while it still holds what the CRM filled it with.
  const blanks = Object.fromEntries(Object.entries(before.filled).filter(([k, v]) => same(keep[k as keyof typeof keep], v.after)).map(([k, v]) => [k, v.before]));
  db.update(rfp_opportunities).set({ ...blanks, zoho_rfp_record_id: before.keep_record, zoho_deal_id: before.keep_deal }).where(eq(rfp_opportunities.rfp_id, keep.rfp_id)).run();
  db.update(rfp_opportunities).set({ zoho_rfp_record_id: record, zoho_deal_id: before.copy_deal }).where(eq(rfp_opportunities.rfp_id, copy.rfp_id)).run();
  db.update(zoho_rfp_records).set({ rfp_id: copy.rfp_id }).where(eq(zoho_rfp_records.zoho_record_id, record)).run();
  // Write-back reads a record's newest link, so the copy's link is said again.
  const stored = db.select().from(zoho_rfp_records).where(eq(zoho_rfp_records.zoho_record_id, record)).get();
  recordCrmLink(db, { ...copy, zoho_rfp_record_id: record }, record, (stored?.row ?? {}) as Record<string, string>, actor_id, "user");
  return null;
}

/** Takes back a hand close or reopen while it is still the newest move on the RFP. */
export const reverseHandMove: Reverser = Object.assign(
  (db: Db, e: WorkflowEventRow, by: Parameters<Reverser>[2]) => {
    const rfp = e.rfp_id ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.rfp_id)).get() : undefined;
    if (!rfp || !e.previous_state) return { ok: false as const, why: "That RFP cannot be found, so there is nothing to put back." };
    const newest = db
      .select({ id: workflow_events.event_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp.rfp_id), eq(workflow_events.event_type, "rfp.state_changed")))
      .orderBy(desc(workflow_events.sequence))
      .get();
    if (rfp.lifecycle_state !== e.new_state || newest?.id !== e.event_id) return { ok: false as const, why: "The RFP has moved on since, so it stays where it is now." };
    const m = metaOf(e);
    const closing = typeof m.close_reason === "string";
    if (closing) {
      const stays = crmBack(db, rfp.rfp_id, m, by.principal.actor_id);
      if (stays) return { ok: false as const, why: stays };
    }
    const to = e.previous_state as RfpLifecycleState;
    db.update(rfp_opportunities).set({ lifecycle_state: to, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    appendEvent(db, by.principal, {
      rfp_id: rfp.rfp_id,
      event_type: "rfp.state_changed",
      previous_state: e.new_state,
      new_state: to,
      reason: by.reason ?? UNDID,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      // A reopen taken back closes the RFP as it was closed before (by hand, or by its outcome), so the header and Reopen read it as before.
      metadata: { ...(isClosed(to) ? closedAs(db, rfp.rfp_id, to, e.sequence) : { by_hand: true, reopened: true }), ...reverses(e, by) },
    });
    return { ok: true as const };
  },
  { takes: handMove },
);

/** How the close a reopen undid was made: a hand close's reason, or nothing for a close by outcome or a CRM import. */
function closedAs(db: Db, rfp_id: string, state: string, before: number): { by_hand?: true; close_reason?: string } {
  const close = db
    .select({ metadata: workflow_events.metadata, sequence: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "rfp.state_changed"), eq(workflow_events.new_state, state)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .find((r) => r.sequence < before);
  const m = close ? metaOf(close) : {};
  return m.by_hand && typeof m.close_reason === "string" ? { by_hand: true, close_reason: m.close_reason } : {};
}

export const CLOSE_REVERSERS = { "rfp.state_changed": reverseHandMove };
