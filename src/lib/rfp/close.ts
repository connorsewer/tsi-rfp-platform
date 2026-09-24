import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { transition } from "@/lib/decide/context";
import { CLOSED_STATES } from "./portfolio-views";

/**
 * Closing an RFP by hand, and undoing it. Three reasons, each a closed state the rest of
 * the app already reads: TSI withdrew (withdrawn_closed), the issuer cancelled
 * (cancelled_closed), or it was added twice (cancelled_closed, marked duplicate, so it
 * never counts as a bid). Nothing is deleted. The move is an ordinary `rfp.state_changed`
 * with `by_hand`, which is what Reopen looks for and what makes a Zoho re-import leave it be.
 */

export const CLOSE_REASONS = {
  withdrawn: { to: "withdrawn_closed", label: "We withdrew" },
  cancelled: { to: "cancelled_closed", label: "The issuer cancelled it" },
  duplicate: { to: "cancelled_closed", label: "It's a duplicate" },
} as const satisfies Record<string, { to: RfpLifecycleState; label: string }>;
export type CloseReason = keyof typeof CLOSE_REASONS;

export type CloseResult = { ok: true; message: string } | { ok: false; message: string };

const isClosed = (s: string) => CLOSED_STATES.has(s);

export function closeRfp(db: Db, input: { rfp_id: string; reason: string; note: string; actor_id: string }): CloseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const kind = input.reason as CloseReason;
  if (!(kind in CLOSE_REASONS)) return { ok: false, message: "Pick why it's closing." };
  const note = input.note.trim();
  if (!note && kind !== "duplicate") return { ok: false, message: "Add a line on why, for the record." };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP doesn't exist." };
  if (isClosed(rfp.lifecycle_state)) return { ok: false, message: "This RFP is already closed." };
  const { to, label } = CLOSE_REASONS[kind];
  try {
    transition(db, {
      rfp_id: rfp.rfp_id,
      from: rfp.lifecycle_state,
      to,
      correlation_id: rfp.rfp_id,
      actor_id: input.actor_id,
      actor_type: "user",
      reason: [label, note].filter(Boolean).join(": "),
      metadata: { by_hand: true, close_reason: kind, note: note || null },
      patch: { next_action: null, blocker: null },
    });
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  return { ok: true, message: kind === "duplicate" ? "Closed as a duplicate. It won't count as a bid." : "Closed. Reopen it from the same place if that was a mistake." };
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

export function reopenRfp(db: Db, input: { rfp_id: string; actor_id: string }): CloseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP doesn't exist." };
  const closed = handClose(db, rfp.rfp_id);
  if (!closed) return { ok: false, message: "Only an RFP closed by hand can be reopened here. An outcome is changed from Debrief." };
  try {
    transition(db, {
      rfp_id: rfp.rfp_id,
      from: rfp.lifecycle_state,
      to: closed.from,
      correlation_id: rfp.rfp_id,
      actor_id: input.actor_id,
      actor_type: "user",
      reason: "Reopened by hand.",
      metadata: { by_hand: true, reopened: true },
    });
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  return { ok: true, message: "Reopened where it left off." };
}
