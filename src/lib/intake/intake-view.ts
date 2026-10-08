import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { RFX_TYPE, type RfxType } from "@/lib/domain/enums";
import { accounts, intake_events, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { peopleWhoLeft } from "@/lib/people/directory";
import type { FitHistory, FitText } from "@/lib/radar/fit";
import { intakeFit, loadFitHistory } from "@/lib/radar/history";
import { RFP_LINES } from "@/lib/rfp/entity";
import { addendumTarget, noticeTarget, type AddendumTarget } from "./addenda";
import { classificationFailures, intakeDetail, intakeRfxType, routedOwners, stagedText, type IntakeEventRow } from "./intake";
import { intakePrefill } from "./prefill";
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
  /** Opportunity radar: how bids like this went, on an open item the system read. */
  fit: FitText | null;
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
  const history = loadFitHistory(db);
  const reads = latestReads(db, open.map((r) => r.intake_event_id));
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
    fit:
      // The same items the decision form reads it for: open, read, not a duplicate, not an addendum to an RFP on file.
      !r.review_outcome && r.classification !== "unclassified" && !failures.has(r.intake_event_id) && !r.duplicate_of_intake_event_id && !addendumTarget(db, r) && !noticeTarget(db, r)
        ? intakeFit(history, {
            issuer_name: issuerFromSender(r.sender_name ?? r.source_name ?? ""),
            suggested_line: r.recommended_line_of_business,
            line_beside: reads.get(r.intake_event_id)?.line ?? null,
            rfx_type: reads.get(r.intake_event_id)?.rfx_type ?? null,
          })
        : null,
  }));
}

/** The line and RFP type the latest read of each item settled on, in one query (the list reads them per open row). */
function latestReads(db: Db, ids: string[]): Map<string, { line: string | null; rfx_type: RfxType | null }> {
  const out = new Map<string, { line: string | null; rfx_type: RfxType | null }>();
  if (!ids.length) return out;
  const events = db
    .select({ id: workflow_events.intake_event_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(inArray(workflow_events.intake_event_id, ids), eq(workflow_events.event_type, "intake_event.classified")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  for (const e of events) {
    const m = e.metadata as ClassifiedMeta & { rfx_type?: string | null };
    const t = m?.rfx_type;
    out.set(e.id!, { line: lineOfRead(m), rfx_type: t && (RFX_TYPE as readonly string[]).includes(t) ? (t as RfxType) : null });
  }
  return out;
}

/** Set-aside M17: someone "Route to an owner" can send an item to. */
export interface PersonChoice {
  person_id: string;
  name: string;
  /** Department or title, so two people with close names are told apart. */
  hint: string | null;
  /**
   * D-175: whether a routed item reaches them. "decides": it lands on their Today; "invited": it will,
   * once they accept their invite; "views": they sign in as a viewer and can't decide it; "none": no sign-in.
   */
  reach: "decides" | "invited" | "views" | "none";
}

/** Everyone on the People list who hasn't left, by name. */
export function routeChoices(db: Db): PersonChoice[] {
  const left = new Set(peopleWhoLeft(db).values());
  const signIns = new Map(
    db.select({ id: accounts.person_id, role: accounts.role, off: accounts.turned_off_at, password: accounts.password_hash }).from(accounts).all().map((a) => [a.id, a] as const),
  );
  const reach = (id: string): PersonChoice["reach"] => {
    const a = signIns.get(id);
    if (!a || a.off) return "none";
    if (a.role === "viewer") return "views";
    return a.password ? "decides" : "invited";
  };
  return db
    .select({ person_id: people.person_id, name: people.name, department: people.department, title: people.title })
    .from(people)
    .all()
    .filter((p) => !left.has(p.person_id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ person_id: p.person_id, name: p.name, hint: p.department || p.title || null, reach: reach(p.person_id) }));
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
  /** D-126: the RFP waiting on its result that this reads as the award or regret notice for. */
  noticeFor: AddendumTarget | null;
  /** Prefill for Convert to an RFP. AI plan 3.5: everything intake read, each a suggestion the person keeps or edits. */
  convert: {
    rfp_name: string;
    issuer_name: string;
    solicitation_number: string;
    /** The latest read's RFP type, "" when it didn't settle on one. */
    rfx_type: string;
    /** A bare day, "" when the notice names none. */
    due: string;
    /** The words the day was read from. */
    due_said: string | null;
  };
  /** Opportunity radar: how bids like this went. Not on an addendum, which belongs to an RFP already. */
  fit: FitText | null;
}

/** `history` lets a queue load the past bids once for every item (fit.ts). */
export function decisionItem(db: Db, row: IntakeEventRow, failed: boolean, history?: FitHistory): IntakeDecisionItem {
  const read = row.classification !== "unclassified" && !failed;
  const addendumFor = addendumTarget(db, row);
  const noticeFor = addendumFor ? null : noticeTarget(db, row);
  const beside = read && row.recommended_line_of_business === "TSI_CANADA" ? lineBeside(db, row.intake_event_id) : null;
  const issuer_name = issuerFromSender(row.sender_name ?? row.source_name ?? "");
  const rfx_type = read ? intakeRfxType(db, row.intake_event_id) : null;
  return {
    id: row.intake_event_id,
    subject: row.subject_line ?? "No subject",
    // A named RFP outranks the classifier: an addendum or an award notice is never a new opportunity.
    suggestedOutcome: addendumFor || noticeFor ? ADD_TO_RFP_OUTCOME : read ? suggestedOutcome(row.recommended_action) : null,
    suggestedLob: read ? row.recommended_line_of_business : null,
    lineBeside: beside,
    addendumFor,
    noticeFor,
    convert: convertPrefill(db, row, issuer_name, rfx_type),
    fit:
      read && !addendumFor && !noticeFor && !row.duplicate_of_intake_event_id && !row.review_outcome
        ? intakeFit(history ?? loadFitHistory(db), { issuer_name, suggested_line: row.recommended_line_of_business, line_beside: beside, rfx_type })
        : null,
  };
}

/** AI plan 3.5: the RFP intake drafts. Words the notice carries, plus the read's type when there is a read. */
function convertPrefill(db: Db, row: IntakeEventRow, issuer_name: string, rfx_type: RfxType | null): IntakeDecisionItem["convert"] {
  const detail = intakeDetail(db, row.intake_event_id);
  const text = [row.subject_line, detail.notes, stagedText(detail.files, 3000)].filter(Boolean).join("\n");
  const found = intakePrefill(text, new Date(row.received_datetime));
  return {
    // D-149: the bid's own title the read found; the email subject is often the buyer's name.
    rfp_name: readTitle(db, row.intake_event_id) ?? row.subject_line ?? "",
    issuer_name,
    solicitation_number: found.solicitation_number ?? "",
    rfx_type: rfx_type ?? "",
    due: found.due ?? "",
    due_said: found.due_said,
  };
}

/** The title the latest read found in the notice or its files. */
function readTitle(db: Db, intake_event_id: string): string | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.classified")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const title = (ev?.metadata as { rfp_title?: string | null } | undefined)?.rfp_title;
  return title?.trim() || null;
}

/** A Canada read replaces the line on the row (D-041); the line Jev or the written read named is still in the read. */
function lineBeside(db: Db, intake_event_id: string): string | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.classified")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return lineOfRead(ev?.metadata as ClassifiedMeta | undefined);
}

type ClassifiedMeta = { jev_read?: { line_of_business?: { label?: string } | null }; written_read?: { recommended_line_of_business?: string | null } } | undefined;

function lineOfRead(m: ClassifiedMeta): string | null {
  const lines = RFP_LINES as readonly string[];
  return [m?.jev_read?.line_of_business?.label, m?.written_read?.recommended_line_of_business].find((l): l is string => !!l && lines.includes(l)) ?? null;
}

/** "Purchasing, City of Maple Ridge" names the buyer's office; the issuer is the buyer. Pure. */
export function issuerFromSender(sender: string): string {
  return sender.replace(/^\s*(purchasing|procurement|contracts?|bids?|solicitations?|sourcing|supply chain|finance)(\s+(department|dept\.?|office|services|division|team))?\s*[,:|\u2013\u2014-]\s*/i, "").trim() || sender;
}

/** A failed classification, in a sentence a person can act on; the provider's words go under Details. */
export const CLASSIFIER_FAILED = "The classifier couldn't read this one. Route it by hand; nothing waits on it.";
