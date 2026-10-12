import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { rfp_opportunities } from "@/lib/domain/schema";

/**
 * WO-ask step 2: the one reverse of `rfp.details_edited`, for Undo this turn. Every act that saves
 * an RFP's details writes `{ before, after }` by column (`./details`), so the reverse puts back each
 * column in `before` while every column still holds what `after` says, and the row's stamp with them.
 * A save it doesn't know the columns of was never Undo's: `takes` names the columns it puts back,
 * and an act that saves another column widens this list rather than registering a reverser of its own.
 */

type Rfp = typeof rfp_opportunities.$inferSelect;

/** The columns a details save may change, all of which this reverse can put back. */
const COLUMNS = new Set<keyof Rfp & string>([
  "rfp_name",
  "issuer_name",
  "solicitation_number",
  "line_of_business",
  "entity",
  "submission_timezone",
  "submission_deadline",
  "rfx_type",
  "questions_deadline",
  "account_type",
  "estimated_annual_value_usd",
  "estimated_total_value_usd",
  "strategic_value",
  "complexity_candidate",
  "service_scope",
  "proposal_writer_ids",
  "submission_method",
  "value_source",
]);

const sides = (e: WorkflowEventRow) => {
  const m = (e.metadata ?? {}) as { before?: Record<string, unknown>; after?: Record<string, unknown>; previous_updated_at?: unknown };
  return { before: m.before ?? {}, after: m.after ?? {}, stamp: typeof m.previous_updated_at === "string" ? m.previous_updated_at : null };
};

export const reverseDetails: Reverser = Object.assign(
  ((db, e, by) => {
    const { before, after, stamp } = sides(e);
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.related_object_id ?? "")).get();
    if (!rfp) return { ok: false, why: "That RFP is no longer on file, so there is nothing to put back." };
    const name = `“${rfp.rfp_name}”`;
    const keys = Object.keys(after) as (keyof Rfp & string)[];
    if (!stamp) return { ok: false, why: `The record doesn't say what ${name}'s details were before, so they stay as they are now.` };
    if (keys.some((k) => canonical(rfp[k] ?? null) !== canonical(after[k] ?? null))) return { ok: false, why: `${name}'s details have changed since, so they stay as they are now.` };
    const back = Object.fromEntries(keys.map((k) => [k, before[k] ?? null])) as Partial<Rfp>;
    db.update(rfp_opportunities)
      .set({ ...back, updated_at: stamp })
      .where(eq(rfp_opportunities.rfp_id, rfp.rfp_id))
      .run();
    appendEvent(db, by.principal, {
      rfp_id: rfp.rfp_id,
      event_type: "rfp.details_edited",
      reason: UNDID,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { before: after, after: back, previous_updated_at: rfp.updated_at, updated_at: stamp, ...reverses(e, by) },
    });
    return { ok: true };
  }) as Reverser,
  {
    takes: (e: WorkflowEventRow) => {
      const keys = Object.keys(sides(e).after);
      return keys.length > 0 && keys.every((k) => COLUMNS.has(k as keyof Rfp & string));
    },
  },
);
