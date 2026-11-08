import type { Db } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { rowName } from "@/lib/extract/row-name-db";

/**
 * The reverse of Drafting's two field changes, for Undo this turn
 * (`@/lib/actions/reverse`): a question's owner and the RFP's drafting notes. Each goes back by the
 * same kind of event, before and after swapped, and only while the field still holds what the act
 * left. Owners the retired Fill from areas placed (`rule` other than "manual", before D-302) were
 * its own run's, so Undo never takes them.
 */

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const label = (e: WorkflowEventRow, r?: { rfp_id: string; requirement_id: string; source_label: string | null; ordinal: number }, db?: Db) =>
  r ? (db ? rowName(db, r) : (r.source_label ?? `#${r.ordinal + 1}`)) : typeof meta(e).source_label === "string" ? (meta(e).source_label as string) : "That question";

/** A question's owner, as one person named it, goes back to who it was before while nobody has changed it since. */
const reverseOwner: Reverser = (db, e, by) => {
  const row = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer on the list, so there is nothing to put back.` };
  if ((row.proposed_domain_owner_id ?? null) !== (e.new_state ?? null)) return { ok: false, why: `${label(e, row, db)} has a different owner since, so it stays as it is now.` };
  const back = e.previous_state ?? null;
  db.update(requirements).set({ proposed_domain_owner_id: back }).where(eq(requirements.requirement_id, row.requirement_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: row.rfp_id,
    event_type: "requirement.owner_assigned",
    previous_state: row.proposed_domain_owner_id ?? null,
    new_state: back,
    reason: UNDID,
    related_object_type: "requirement",
    related_object_id: row.requirement_id,
    metadata: { previous_owner_id: row.proposed_domain_owner_id ?? null, owner_id: back, source_label: row.source_label, batch_size: 1, rule: "undo", ...reverses(e, by) },
  });
  return { ok: true };
};
reverseOwner.takes = (e) => meta(e).rule === "manual";

/**
 * The drafting notes go back to the words before while they still read as the act left them, and
 * the RFP's last change with them while nothing else has changed it since.
 */
const reverseNotes: Reverser = (db, e, by) => {
  const rfp = e.rfp_id ? db.select({ notes: rfp_opportunities.drafting_notes, updated_at: rfp_opportunities.updated_at }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.rfp_id)).get() : undefined;
  if (!rfp || !e.rfp_id) return { ok: false, why: "That RFP is gone, so there is nothing to put back." };
  if ((rfp.notes ?? null) !== (e.new_state ?? null)) return { ok: false, why: "The drafting notes changed since, so they stay as they are now." };
  const back = e.previous_state ?? null;
  const m = meta(e);
  const updated_at = rfp.updated_at === m.updated_at && typeof m.updated_at_before === "string" ? m.updated_at_before : new Date().toISOString();
  db.update(rfp_opportunities).set({ drafting_notes: back, updated_at }).where(eq(rfp_opportunities.rfp_id, e.rfp_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "drafting.notes_saved",
    previous_state: rfp.notes ?? null,
    new_state: back,
    reason: UNDID,
    related_object_type: "rfp_opportunity",
    related_object_id: e.rfp_id,
    metadata: { ...reverses(e, by) },
  });
  return { ok: true };
};

/** Each Drafting event Undo this turn can reverse beside the versions (`lib/ask/draft-undo.ts`), by type. */
export const DRAFTING_REVERSERS = {
  "requirement.owner_assigned": reverseOwner,
  "drafting.notes_saved": reverseNotes,
} satisfies Record<string, Reverser>;
