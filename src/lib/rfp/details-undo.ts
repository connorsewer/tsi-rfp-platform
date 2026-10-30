import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { rfp_opportunities } from "@/lib/domain/schema";

/**
 * The one reverse of `rfp.details_edited`, for Undo this turn (`@/lib/actions/reverse`).
 * Every column the event's `before` names goes back, by the same kind of event with the sides
 * swapped, while each still holds what `after` says the act left. Slices share it (waves, fork 2):
 * `takes` names the columns it puts back, and an act that saves another column widens `COLUMNS`,
 * never a second reverser for the type.
 */

type Rfp = typeof rfp_opportunities.$inferSelect;
type Column = keyof Rfp & string;

/** The columns a details save may change, all of which this reverse can put back. */
const COLUMNS = new Set<Column>([
  "rfp_name",
  "issuer_name",
  "client_short_name",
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
  const m = (e.metadata ?? {}) as { before?: Record<string, unknown>; after?: Record<string, unknown> };
  return { before: m.before ?? {}, after: m.after ?? {} };
};

export const reverseDetailsEdited: Reverser = Object.assign(
  ((db, e, by) => {
    const { before, after } = sides(e);
    const rfp = e.rfp_id ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.rfp_id)).get() : undefined;
    if (!rfp) return { ok: false, why: "That RFP cannot be found, so there is nothing to put back." };
    const columns = Object.keys(after) as Column[];
    if (columns.some((c) => !(c in before))) return { ok: false, why: "The record does not say what the RFP's details were before, so they stay as they are now." };
    if (columns.some((c) => canonical(rfp[c]) !== canonical(after[c]))) return { ok: false, why: "The RFP's details have changed since, so they stay as they are now." };
    // The RFP's last change goes back too while nothing else has changed it since.
    const m = e.metadata as { updated_at?: unknown; updated_at_before?: unknown };
    const untouched = rfp.updated_at === m.updated_at && typeof m.updated_at_before === "string";
    db.update(rfp_opportunities)
      .set({ ...Object.fromEntries(columns.map((c) => [c, before[c]])), updated_at: untouched ? (m.updated_at_before as string) : new Date().toISOString() })
      .where(eq(rfp_opportunities.rfp_id, rfp.rfp_id))
      .run();
    appendEvent(db, by.principal, {
      rfp_id: rfp.rfp_id,
      event_type: "rfp.details_edited",
      reason: UNDID,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { before: after, after: before, ...reverses(e, by) },
    });
    return { ok: true };
  }) as Reverser,
  {
    takes: (e: WorkflowEventRow) => {
      const keys = Object.keys(sides(e).after);
      return keys.length > 0 && keys.every((k) => COLUMNS.has(k as Column));
    },
  },
);
