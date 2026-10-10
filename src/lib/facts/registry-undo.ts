import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { fact_stewardship } from "@/lib/domain/schema";
import { DEFAULT_REVIEW_DAYS } from "./terms";

/**
 * WO-ask step 2 (S2e-3). The reverse of setting who keeps a fact, for Undo this turn
 * (`@/lib/actions/reverse`). The owner, the backup and how often it is checked go back to what the
 * event says they were, by the same kind of event, and only while the fact's row still holds all
 * three as the act left them. A row the act made goes again unless someone has confirmed the fact
 * since; then it keeps the confirmation, with nobody keeping it.
 */

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const label = (e: WorkflowEventRow) => (typeof meta(e).label === "string" ? `“${meta(e).label as string}”` : "That fact");

export const reverseFactOwner: Reverser = (db, e, by) => {
  const m = meta(e);
  const row = e.related_object_id ? db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  if ((row.owner_id ?? null) !== str(m.owner_id) || (row.backup_id ?? null) !== str(m.backup_id) || row.review_every_days !== m.review_every_days)
    return { ok: false, why: `Who keeps ${label(e)} has changed since, so it stays as it is now.` };
  const back = {
    owner_id: str(m.previous_owner_id),
    backup_id: str(m.previous_backup_id),
    review_every_days: typeof m.previous_review_every_days === "number" ? m.previous_review_every_days : DEFAULT_REVIEW_DAYS,
  };
  const madeIt = m.updated_at_before === null;
  // The row's last change goes back too while nothing else has changed it since.
  const untouched = row.updated_at === m.updated_at;
  if (madeIt && untouched && !row.confirmed_at) db.delete(fact_stewardship).where(eq(fact_stewardship.fact_id, row.fact_id)).run();
  else
    db.update(fact_stewardship)
      .set({ ...back, updated_at: untouched && typeof m.updated_at_before === "string" ? m.updated_at_before : new Date().toISOString() })
      .where(eq(fact_stewardship.fact_id, row.fact_id))
      .run();
  appendEvent(db, by.principal, {
    event_type: "fact.owner_set",
    reason: UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: {
      label: m.label ?? null,
      ...back,
      previous_owner_id: row.owner_id ?? null,
      previous_backup_id: row.backup_id ?? null,
      previous_review_every_days: row.review_every_days,
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

/** The registry event Undo this turn can reverse. */
export const REGISTRY_REVERSERS = {
  "fact.owner_set": reverseFactOwner,
} satisfies Record<string, Reverser>;
