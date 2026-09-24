import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { peopleWhoLeft } from "@/lib/people/directory";
import { RFP_LINES } from "@/lib/rfp/entity";
import { addendumTarget, type AddendumTarget } from "./addenda";
import { classificationFailures, routedOwners, type IntakeEventRow } from "./intake";
import { suggestedOutcome, ADD_TO_RFP_OUTCOME } from "./outcomes";
import { DEMO_SOURCE_NAME } from "./seed";

export { CLOSING_OUTCOMES, INTAKE_DECISIONS, INTAKE_OUTCOMES, outcomeLabel, suggestedOutcome } from "./outcomes";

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
  /** Set-aside M17: who a routed item went to. */
  routed_to: string | null;
  /** Waiting on a person: human review required and nothing recorded yet. */
  mine: boolean;
  /** No outcome recorded yet: the To review filter. */
  open: boolean;
}

/**
 * Every item still waiting on a decision, then the latest 50 decided ones, newest first within
 * each (I-03). The list page shows the open ones by default.
 */
export function intakeList(db: Db): IntakeListRow[] {
  const open = db.select().from(intake_events).where(isNull(intake_events.review_outcome)).orderBy(desc(intake_events.received_datetime)).all();
  const openIds = new Set(open.map((r) => r.intake_event_id));
  const decided = db
    .select()
    .from(intake_events)
    .orderBy(desc(intake_events.received_datetime))
    .limit(50 + open.length)
    .all()
    .filter((r) => !openIds.has(r.intake_event_id))
    .slice(0, 50);
  const rows = [...open, ...decided].sort((a, b) => b.received_datetime.localeCompare(a.received_datetime));
  const failures = classificationFailures(db);
  const rfpIds = rows.map((r) => r.converted_rfp_id).filter((x): x is string => !!x);
  const routed = routedOwners(db, rows.filter((r) => r.review_outcome === "routed").map((r) => r.intake_event_id));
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
    routed_to: routed.get(r.intake_event_id)?.name ?? null,
    mine: r.human_review_required && !r.review_outcome,
    open: !r.review_outcome,
  }));
}

/** Set-aside M17: someone "Route to an owner" can send an item to. */
export interface PersonChoice {
  person_id: string;
  name: string;
  /** Department or title, so two people with close names are told apart. */
  hint: string | null;
}

/** Everyone on the People list who hasn't left, by name. */
export function routeChoices(db: Db): PersonChoice[] {
  const left = new Set(peopleWhoLeft(db).values());
  return db
    .select({ person_id: people.person_id, name: people.name, department: people.department, title: people.title })
    .from(people)
    .all()
    .filter((p) => !left.has(p.person_id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ person_id: p.person_id, name: p.name, hint: p.department || p.title || null }));
}

/** What the shared decision form needs about one item (I-02): the same on Today and on Intake. */
export interface IntakeDecisionItem {
  id: string;
  subject: string;
  suggestedOutcome: string | null;
  suggestedLob: string | null;
  /** Beside a TSI Canada read, the line of business the reads also named, so the form still prefills one. */
  lineBeside: string | null;
  /** The open RFP this reads as an addendum to, when it does. */
  addendumFor: AddendumTarget | null;
  /** Prefill for Convert to an RFP. */
  convert: { rfp_name: string; issuer_name: string };
}

export function decisionItem(db: Db, row: IntakeEventRow, failed: boolean): IntakeDecisionItem {
  const read = row.classification !== "unclassified" && !failed;
  const addendumFor = addendumTarget(db, row);
  return {
    id: row.intake_event_id,
    subject: row.subject_line ?? "No subject",
    // A named RFP outranks the classifier: an addendum is never a new opportunity.
    suggestedOutcome: addendumFor ? ADD_TO_RFP_OUTCOME : read ? suggestedOutcome(row.recommended_action) : null,
    suggestedLob: read ? row.recommended_line_of_business : null,
    lineBeside: read && row.recommended_line_of_business === "TSI_CANADA" ? lineBeside(db, row.intake_event_id) : null,
    addendumFor,
    convert: { rfp_name: row.subject_line ?? "", issuer_name: issuerFromSender(row.sender_name ?? row.source_name ?? "") },
  };
}

/** A Canada read replaces the line on the row (D-041); the line Jev or the written read named is still in the read. */
function lineBeside(db: Db, intake_event_id: string): string | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.classified")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const m = ev?.metadata as { jev_read?: { line_of_business?: { label?: string } | null }; written_read?: { recommended_line_of_business?: string | null } } | undefined;
  const lines = RFP_LINES as readonly string[];
  return [m?.jev_read?.line_of_business?.label, m?.written_read?.recommended_line_of_business].find((l): l is string => !!l && lines.includes(l)) ?? null;
}

/** "Purchasing, City of Maple Ridge" names the buyer's office; the issuer is the buyer. Pure. */
export function issuerFromSender(sender: string): string {
  return sender.replace(/^\s*(purchasing|procurement|contracts?|bids?|solicitations?|sourcing|supply chain|finance)(\s+(department|dept\.?|office|services|division|team))?\s*[,:|\u2013\u2014-]\s*/i, "").trim() || sender;
}

/** A failed classification, in a sentence a person can act on; the provider's words go under Details. */
export const CLASSIFIER_FAILED = "The classifier couldn't read this one. Route it by hand; nothing waits on it.";
