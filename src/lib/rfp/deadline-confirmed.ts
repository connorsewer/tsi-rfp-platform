import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events, type rfp_opportunities } from "@/lib/domain/schema";
import { isoOrNull } from "@/lib/extract/iso";

type Rfp = typeof rfp_opportunities.$inferSelect;

/** The person whose act put the current deadline on the RFP, or null when it came from the read or the CRM. */
export interface DeadlineConfirmation {
  by: string;
  at: string;
}

const SAME = (a: unknown, b: string) => typeof a === "string" && Date.parse(a) === Date.parse(b);

/**
 * D-259. Whether a person stands behind the submission deadline as it is now: they confirmed it on
 * Fields, typed it in the RFP's details, or moved it from an addendum. A later write by anyone else
 * (a read, a CRM import) leaves no person behind the new value, so it reads as unconfirmed again.
 */
export function deadlineConfirmation(db: Db, rfp: Rfp): DeadlineConfirmation | null {
  const due = rfp.submission_deadline;
  if (!due) return null;
  const events = db
    .select({ type: workflow_events.event_type, by: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(
      and(
        eq(workflow_events.rfp_id, rfp.rfp_id),
        eq(workflow_events.actor_type, "user"),
        inArray(workflow_events.event_type, ["extraction.field_confirmed", "rfp.details_edited", "package_item.addendum_checked"]),
      ),
    )
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const e of events) {
    const m = (e.metadata ?? {}) as Record<string, unknown>;
    const hit =
      e.type === "extraction.field_confirmed"
        ? m.field_name === "submission_deadline" && typeof m.human_value === "string" && SAME(isoOrNull(m.human_value, rfp.submission_timezone), due)
        : e.type === "rfp.details_edited"
          ? SAME((m.after as Record<string, unknown> | undefined)?.submission_deadline, due)
          : Array.isArray(m.moved) && (m.moved as Array<{ field?: string; to?: string }>).some((x) => x.field === "submission_deadline" && SAME(x.to, due));
    if (hit) return { by: e.by, at: e.at };
  }
  return null;
}
