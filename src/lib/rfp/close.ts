import { and, desc, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { people, rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { notPractice } from "@/lib/tour/practice-scope";
import { blanksFrom, crmFields, personMatcher, recordCrmLink, sameIssuer, toRecord } from "./zoho-import";
import { transition } from "@/lib/decide/context";
import { isClosed } from "./lifecycle";
import { label } from "./labels";
import { txDb } from "@/lib/domain/tx";
import type { CrmAdapter } from "@/lib/crm/adapter";
import { log } from "@/lib/log/logger";

/**
 * Closing an RFP by hand, and undoing it. Three reasons, each a closed state the rest of
 * the app already reads: TSI withdrew (withdrawn_closed), the issuer cancelled
 * (cancelled_closed), or it was added twice (cancelled_closed, marked duplicate, so it
 * never counts as a bid). Nothing is deleted. The move is an ordinary `rfp.state_changed`
 * with `by_hand`, which is what Reopen looks for and what makes a CRM re-import leave it be.
 *
 * A duplicate names the RFP it copies. When only the copy is linked to the CRM, the link moves
 * to the RFP kept, so the kept one goes on getting the CRM's changes and write-back (D-144).
 * D-348: so does it when the kept RFP's own CRM record was deleted in the CRM, since a dead
 * link holds nothing worth keeping.
 */

export const CLOSE_REASONS = {
  withdrawn: { to: "withdrawn_closed", label: "We withdrew" },
  cancelled: { to: "cancelled_closed", label: "The issuer cancelled it" },
  duplicate: { to: "cancelled_closed", label: "This is a duplicate" },
} as const satisfies Record<string, { to: RfpLifecycleState; label: string }>;
export type CloseReason = keyof typeof CLOSE_REASONS;

/**
 * D-568: what a duplicate close that moved the CRM link found, on its event: the copy's deal and stored records, the kept
 * RFP's own record and deal, and each field of the kept RFP it filled from the CRM, before and after.
 */
export interface CrmBefore {
  /** The copy's CRM record, which moved to the kept RFP. */
  record: string;
  copy_deal: string | null;
  keep_record: string | null;
  keep_deal: string | null;
  /** The stored CRM records the copy held, which moved to the kept RFP. */
  records: string[];
  filled: Record<string, { before: unknown; after: unknown }>;
}

export type CloseResult = { ok: true; message: string } | { ok: false; message: string };


export interface DuplicateCandidate {
  rfp_id: string;
  name: string;
  state: RfpLifecycleState;
  crm: boolean;
}

const normNumber = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** RFPs this one may copy: the same buyer or the same solicitation number, newest first. A cancelled or duplicate one is never kept. */
export function duplicateCandidates(db: Db, rfp_id: string): DuplicateCandidate[] {
  const me = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!me) return [];
  const number = normNumber(me.solicitation_number);
  return db
    .select()
    .from(rfp_opportunities)
    .where(and(ne(rfp_opportunities.rfp_id, rfp_id), notPractice(rfp_opportunities.rfp_id)))
    .orderBy(desc(rfp_opportunities.created_at))
    .all()
    .filter((r) => r.lifecycle_state !== "cancelled_closed")
    .filter((r) => sameIssuer(r.issuer_name, me.issuer_name) || (number.length > 2 && normNumber(r.solicitation_number) === number))
    .slice(0, 12)
    .map((r) => ({ rfp_id: r.rfp_id, name: r.rfp_name, state: r.lifecycle_state, crm: Boolean(r.zoho_rfp_record_id) }));
}

/**
 * D-348: whether the CRM says this RFP record no longer exists, asked of that one record. An act calls it
 * before `closeRfp`. False when the CRM is not set up, can't answer or answers anything but "no such record":
 * a link then stays where it is.
 */
export async function crmRecordGone(adapter: Pick<CrmAdapter, "configured" | "rfpRecordGone">, record_id: string): Promise<boolean> {
  if (!adapter.configured() || !adapter.rfpRecordGone) return false;
  try {
    return await adapter.rfpRecordGone(record_id);
  } catch (e) {
    log.warn("crm", "could not ask the CRM whether a record exists", { record_id, error: (e as Error).message });
    return false;
  }
}

/** D-348: the kept RFP's CRM record a duplicate close should ask the CRM about, when the copy's link could replace it. */
export function keptCrmLinkToCheck(db: Db, input: { rfp_id: string; reason: string; keep_rfp_id?: string }): string | null {
  if (input.reason !== "duplicate" || !input.keep_rfp_id) return null;
  const [rfp, keep] = [input.rfp_id, input.keep_rfp_id].map((id) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get());
  if (!rfp?.zoho_rfp_record_id || !keep?.zoho_rfp_record_id || keep.zoho_rfp_record_id === rfp.zoho_rfp_record_id) return null;
  return keep.zoho_rfp_record_id;
}

export function closeRfp(
  db: Db,
  input: { rfp_id: string; reason: string; note: string; actor_id: string; keep_rfp_id?: string; /** D-348: the kept RFP's CRM record the CRM says is gone. */ keep_crm_gone?: string; /** D-568: the act that closes, so Undo takes back only its own closes. */ act?: "rfp_close" },
): CloseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const kind = input.reason as CloseReason;
  if (!(kind in CLOSE_REASONS)) return { ok: false, message: "Choose why it is closing." };
  const note = input.note.trim();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isClosed(rfp.lifecycle_state)) return { ok: false, message: "This RFP is already closed." };
  const { to, label } = CLOSE_REASONS[kind];
  const keep = kind === "duplicate" && input.keep_rfp_id ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.keep_rfp_id)).get() : undefined;
  if (kind === "duplicate" && input.keep_rfp_id && (!keep || keep.rfp_id === rfp.rfp_id)) return { ok: false, message: "Choose the RFP this one copies." };
  // The CRM link follows the RFP kept, unless that one has its own that the CRM still holds (D-348).
  // Only the record the CRM was asked about: a link made while it answered is live.
  const keepDead = Boolean(input.keep_crm_gone && keep?.zoho_rfp_record_id === input.keep_crm_gone);
  const moveCrm = Boolean(keep && rfp.zoho_rfp_record_id && (!keep.zoho_rfp_record_id || keepDead));
  // D-568: what the move found, so Undo puts each piece back while the record still holds what the close left.
  let crmBefore: CrmBefore | null = null;
  try {
    // One transaction, so a close that fails leaves the CRM link where it was.
    db.transaction((txn) => {
      const tx = txDb(txn);
      if (keep && moveCrm) {
        let filled: CrmBefore["filled"] = {};
        tx.update(rfp_opportunities).set({ zoho_rfp_record_id: null, zoho_deal_id: null }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
        tx.update(rfp_opportunities).set({ zoho_rfp_record_id: rfp.zoho_rfp_record_id, zoho_deal_id: keepDead ? (rfp.zoho_deal_id ?? keep.zoho_deal_id) : (keep.zoho_deal_id ?? rfp.zoho_deal_id) }).where(eq(rfp_opportunities.rfp_id, keep.rfp_id)).run();
        // The dead record's stored copy goes, so the kept RFP holds one CRM record, as every reader expects.
        if (keepDead) tx.delete(zoho_rfp_records).where(eq(zoho_rfp_records.zoho_record_id, keep.zoho_rfp_record_id!)).run();
        const records = tx.select({ id: zoho_rfp_records.zoho_record_id }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp.rfp_id)).all().map((r) => r.id);
        tx.update(zoho_rfp_records).set({ rfp_id: keep.rfp_id }).where(eq(zoho_rfp_records.rfp_id, rfp.rfp_id)).run();
        // D-148: the kept RFP takes what the CRM knows that it left blank (the writer, the owner), and
        // dates the two disagree on wait for a person rather than being written over in the CRM.
        const stored = tx.select().from(zoho_rfp_records).where(eq(zoho_rfp_records.zoho_record_id, rfp.zoho_rfp_record_id!)).get();
        const record = stored ? toRecord({ cells: stored.row as Record<string, string>, line: 0 }) : null;
        if (record) {
          const match = personMatcher(tx.select({ person_id: people.person_id, name: people.name }).from(people).all());
          const { zoho_rfp_record_id: _id, ...fields } = crmFields(record, match);
          const patch = blanksFrom(keep, fields);
          if (Object.keys(patch).length) tx.update(rfp_opportunities).set(patch).where(eq(rfp_opportunities.rfp_id, keep.rfp_id)).run();
          filled = Object.fromEntries(Object.entries(patch).map(([k, after]) => [k, { before: keep[k as keyof typeof keep] ?? null, after }]));
          recordCrmLink(tx, keep, rfp.zoho_rfp_record_id!, record.row, input.actor_id, "user");
        }
        crmBefore = { record: rfp.zoho_rfp_record_id!, copy_deal: rfp.zoho_deal_id, keep_record: keep.zoho_rfp_record_id, keep_deal: keep.zoho_deal_id, records, filled };
      }
      // D-568: Undo puts the RFP's last-changed time back while nothing has changed it since.
      const at = new Date().toISOString();
      transition(tx, {
        rfp_id: rfp.rfp_id,
        from: rfp.lifecycle_state,
        to,
        correlation_id: rfp.rfp_id,
        actor_id: input.actor_id,
        actor_type: "user",
        reason: [label, note || keep?.rfp_name].filter(Boolean).join(": "),
        metadata: { by_hand: true, close_reason: kind, note: note || null, ...(input.act ? { act: input.act, updated_at_before: rfp.updated_at, updated_at: at } : {}), blocker_before: rfp.blocker ?? null, ...(keep ? { duplicate_of: keep.rfp_id, crm_moved: moveCrm, ...(keepDead && moveCrm ? { crm_replaced: keep.zoho_rfp_record_id } : {}), ...(crmBefore ? { crm_before: crmBefore } : {}) } : {}) },
        patch: { blocker: null, updated_at: at },
      });
    });
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  // D-568: the RFP is named, so a close Ask made from one misread sentence is plain to see; the close the two acts made comes back with Undo.
  const back = input.act && !keepDead ? ` Undo puts it back${moveCrm ? ", with its CRM record" : ""}.` : " Reopen it from its page if that was a mistake.";
  if (kind === "duplicate") return { ok: true, message: `Closed ${rfp.rfp_name} as a duplicate of ${keep?.rfp_name ?? "another RFP"}. It will not count as a bid.${moveCrm ? ` Its CRM record now follows ${keep!.rfp_name}.${keepDead ? " The old CRM record was deleted in the CRM, so it was replaced." : ""}` : ""}${back}` };
  return { ok: true, message: `Closed ${rfp.rfp_name}.${back}` };
}

/** The hand close that put the RFP where it is now, when that's how it got there. */
export function handClose(db: Db, rfp_id: string) {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || !isClosed(rfp.lifecycle_state)) return null;
  const last = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "rfp.state_changed")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const meta = (last?.metadata ?? {}) as { by_hand?: boolean; close_reason?: CloseReason };
  if (!last || !meta.by_hand || last.new_state !== rfp.lifecycle_state || !last.previous_state) return null;
  return { from: last.previous_state as RfpLifecycleState, reason: meta.close_reason ?? null, at: last.event_at };
}

/**
 * Where an RFP closed with no closing change on record (a CRM import) reopens: a won or lost RFP, or one
 * that went out, at awaiting its outcome; any other at the bid decision.
 */
function defaultReopen(rfp: { lifecycle_state: string; submission_state: string }): RfpLifecycleState {
  const sent = rfp.lifecycle_state === "won_closed" || rfp.lifecycle_state === "lost_closed" || rfp.submission_state === "confirmed";
  return sent ? "awaiting_outcome" : "decision_pending";
}

/**
 * D-545. Where a closed RFP left off: the open state the last change into its closed state came from,
 * whatever made that change (a hand close, a recorded outcome, a passed deadline). When no change is on
 * record, as for an RFP the CRM import made closed, a stated default, with `recorded` false.
 */
export function closedFrom(db: Db, rfp_id: string): { from: RfpLifecycleState; by_hand: boolean; recorded: boolean } | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || !isClosed(rfp.lifecycle_state)) return null;
  const last = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.new_state, rfp.lifecycle_state)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .find((e) => e.previous_state && !isClosed(e.previous_state));
  if (!last) return { from: defaultReopen(rfp), by_hand: false, recorded: false };
  return { from: last.previous_state as RfpLifecycleState, by_hand: !!(last.metadata as { by_hand?: boolean } | null)?.by_hand, recorded: true };
}

export function reopenRfp(db: Db, input: { rfp_id: string; actor_id: string; act?: "rfp_reopen" }): CloseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (!isClosed(rfp.lifecycle_state)) return { ok: false, message: `${rfp.rfp_name} is open.` };
  const closed = closedFrom(db, rfp.rfp_id);
  if (!closed) return { ok: false, message: `${rfp.rfp_name} is open.` };
  const at = new Date().toISOString();
  try {
    transition(db, {
      rfp_id: rfp.rfp_id,
      from: rfp.lifecycle_state,
      to: closed.from,
      correlation_id: rfp.rfp_id,
      actor_id: input.actor_id,
      actor_type: "user",
      reason: "Reopened by hand.",
      metadata: { by_hand: true, reopened: true, ...(input.act ? { act: input.act, updated_at_before: rfp.updated_at, updated_at: at } : {}), ...(closed.by_hand ? {} : { closed_by_outcome: true }), ...(closed.recorded ? {} : { default_stage: true }) },
      patch: { updated_at: at },
    });
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  if (!closed.recorded) return { ok: true, message: `Signet has no record of where this was, so it reopened at ${label(closed.from).toLowerCase()}.` };
  return { ok: true, message: closed.by_hand ? "Reopened where it left off." : "Reopened where it left off. The outcome stays on the record." };
}
