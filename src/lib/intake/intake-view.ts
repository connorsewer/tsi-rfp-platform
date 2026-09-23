import { desc, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events, rfp_opportunities } from "@/lib/domain/schema";
import { classificationFailures } from "./intake";
import { DEMO_SOURCE_NAME } from "./seed";

export { CLOSING_OUTCOMES, INTAKE_OUTCOMES, outcomeLabel, suggestedOutcome } from "./outcomes";

export interface IntakeListRow {
  id: string;
  received: string;
  subject: string;
  demo: boolean;
  duplicate_of: string | null;
  channel: string;
  sender: string | null;
  classification: string;
  /** The provider refused; the row reads "Not scored". */
  failed: boolean;
  confidence: number | null;
  recommended_action: string | null;
  state: string;
  converted: { id: string; name: string } | null;
  review_outcome: string | null;
  /** Waiting on a person: human review required and nothing recorded yet. */
  mine: boolean;
}

export function intakeList(db: Db): IntakeListRow[] {
  const rows = db.select().from(intake_events).orderBy(desc(intake_events.received_datetime)).limit(50).all();
  const failures = classificationFailures(db);
  const rfpIds = rows.map((r) => r.converted_rfp_id).filter((x): x is string => !!x);
  const names = new Map(rfpIds.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfpIds)).all().map((r) => [r.id, r.name] as const) : []);
  return rows.map((r) => ({
    id: r.intake_event_id,
    received: r.received_datetime,
    subject: r.subject_line ?? "No subject",
    demo: r.source_name === DEMO_SOURCE_NAME,
    duplicate_of: r.duplicate_of_intake_event_id,
    channel: r.source_channel,
    sender: r.sender_name,
    classification: r.classification,
    failed: failures.has(r.intake_event_id),
    confidence: r.recommendation_confidence,
    recommended_action: r.recommended_action,
    state: r.state,
    converted: r.converted_rfp_id ? { id: r.converted_rfp_id, name: names.get(r.converted_rfp_id) ?? "the RFP" } : null,
    review_outcome: r.review_outcome,
    mine: r.human_review_required && !r.review_outcome,
  }));
}
