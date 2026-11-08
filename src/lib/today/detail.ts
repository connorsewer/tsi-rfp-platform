import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { beforeApproveMany, type BeforeApprove } from "@/lib/library/before-approve";
import { content_items, extracted_fields, intake_events, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { encodeFlag, type GovEncoding } from "@/lib/tsi/governance-map";
import { lobText, originLabel, topicLabel, typeLabel } from "@/lib/library/labels";
import { requirementsView, type RequirementView } from "@/lib/extract/requirements-view";
import { classificationFailures, intakeDetail } from "@/lib/intake/intake";
import { decisionItem, type IntakeDecisionItem } from "@/lib/intake/intake-view";
import { ROUTE_ANSWER_OUTCOME, routeStatus, type RouteStatus } from "@/lib/intake/route-link";
import { loadFitHistory } from "@/lib/radar/history";
import { actorName } from "@/lib/shell/people";
import { rechecksDue } from "@/lib/library/review-cadence";
import { loadLibraryRows } from "@/lib/library/load";
import { topUsedRows } from "@/lib/library/review-queue";
import { sentSinceCached, usedOf } from "@/lib/library/used";
import { countGrouped } from "@/lib/format/count";
import { committingTsi } from "@/lib/review/triage";
import { byRisk, hasNewText, type RiskInput } from "@/lib/review/risk-order";
import { checkedVersions } from "@/lib/governance/run";
import { checkingIds } from "@/lib/draft/check-answer";
import { byWeight, scoringWeights } from "@/lib/draft/bid-context";
import { REVIEWED } from "@/lib/library/review-progress";
import { CRITICAL_FIELDS, dateToConfirm, fieldLabel } from "./fields";
import { peopleNames } from "@/lib/people/roster";
import { rowsAsWords } from "@/lib/text/rich";
import { rowNamesOf } from "@/lib/extract/row-name-db";

/** Read-only loaders for the forms the Today detail pane renders inline (WO-UI-06). */

export interface OpenField {
  id: string;
  name: string;
  label: string;
  /** "found": a reminder date the read found and no person has confirmed yet (D-259). */
  status: "missing" | "ambiguous" | "conflicting" | "found";
  extracted: string | null;
  /** The read's normalized value, which the form offers in the control when it fits. */
  suggested: string | null;
  critical: boolean;
}

export interface FieldsDetail {
  open: OpenField[];
  settled: number;
  confirmedBy: Map<string, number>;
  /** The RFP's own time zone, when one is set: the clock its dates are picked on (D-259). */
  rfpZone: string | null;
}

/** The latest row per field; open ones in extraction order, plus how many are already settled and by whom. */
export function confirmFieldsDetail(db: Db, rfpId: string): FieldsDetail {
  const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfpId)).orderBy(asc(extracted_fields.created_at)).all();
  const latest = new Map(rows.map((r) => [r.field_name, r] as const));
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get() ?? {};
  const open: OpenField[] = [];
  let settled = 0;
  const confirmedBy = new Map<string, number>();
  for (const r of latest.values()) {
    if (r.status === "missing" || r.status === "ambiguous" || r.status === "conflicting" || (r.status === "found" && dateToConfirm(r, rfp))) {
      open.push({ id: r.extracted_field_id, name: r.field_name, label: fieldLabel(r.field_name), status: r.status, extracted: r.extracted_value, suggested: r.normalized_value, critical: CRITICAL_FIELDS.has(r.field_name) });
    } else {
      settled += 1;
      if (r.confirmed_by) confirmedBy.set(r.confirmed_by, (confirmedBy.get(r.confirmed_by) ?? 0) + 1);
    }
  }
  return { open, settled, confirmedBy, rfpZone: (rfp as { submission_timezone?: string | null }).submission_timezone ?? null };
}

export interface IntakeQueueItem extends IntakeDecisionItem {
  /** D-176: a routed item's standing with the person it went to. */
  route?: RouteStatus | null;
  received: string;
  channel: string;
  sender: string | null;
  senderEmail: string | null;
  portal: string | null;
  /** Each file with its checksum, so it opens at /intake/[id]/file/[checksum]. */
  files: Array<{ name: string; checksum: string }>;
  notes: string | null;
  /** The classifier's reading, when it ran and the provider answered. */
  classification: string | null;
  rationale: string | null;
  confidence: number | null;
  duplicateOf: string | null;
}

/**
 * Every intake item still waiting on a person, oldest first: the classify_intake act's queue.
 * Read or not (I-01 reads on arrival), an item stays here until someone records its outcome.
 */
export function intakeQueue(db: Db, only?: string[]): IntakeQueueItem[] {
  // D-175: a routed_intake act walks just its own item, which already has an outcome.
  const rows = db
    .select()
    .from(intake_events)
    .where(only ? inArray(intake_events.intake_event_id, only.length ? only : [""]) : isNull(intake_events.review_outcome))
    .orderBy(asc(intake_events.received_datetime))
    .all();
  const failures = classificationFailures(db);
  const history = rows.length ? loadFitHistory(db) : undefined;
  return rows.map((r) => {
    const detail = intakeDetail(db, r.intake_event_id);
    const failed = failures.has(r.intake_event_id);
    const read = r.classification !== "unclassified" && !failed;
    const item = decisionItem(db, r, failed, history);
    const route = r.review_outcome === "routed" ? routeStatus(db, r.intake_event_id) : null;
    return {
      ...item,
      route,
      // Someone already chose to route it: the answer, when there is one, is the suggestion; otherwise none.
      suggestedOutcome: r.review_outcome === "routed" ? (route?.answer ? ROUTE_ANSWER_OUTCOME[route.answer.value] : null) : item.suggestedOutcome,
      received: r.received_datetime,
      channel: r.source_channel,
      sender: r.sender_name,
      senderEmail: r.sender_email,
      portal: r.portal_name,
      files: detail.files.map((f) => ({ name: f.original_filename, checksum: f.checksum })),
      notes: detail.notes,
      classification: read ? r.classification : null,
      rationale: read ? r.recommendation_rationale : null,
      confidence: read ? r.recommendation_confidence : null,
      duplicateOf: r.duplicate_of_intake_event_id,
    };
  });
}

/** How much judgment a suggestion leaves: a likely fail first, a likely pass last. */
const GATE_ORDER: Record<string, number> = { likely_fail_candidate: 0, unresolved: 1, conditional_candidate: 2, pass_candidate: 3 };

/** The decide_gates act's gates: every unresolved one, the ones that need judgment first, then package order. */
export function gatesToDecide(db: Db, rfpId: string): Array<RequirementView & { gate: NonNullable<RequirementView["gate"]> }> {
  return requirementsView(db, rfpId)
    .rows.filter((r): r is RequirementView & { gate: NonNullable<RequirementView["gate"]> } => r.gate?.disposition === "unresolved")
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (GATE_ORDER[a.r.gate.classification] ?? 1) - (GATE_ORDER[b.r.gate.classification] ?? 1) || a.i - b.i)
    .map(({ r }) => r);
}

/** The entries with these ids, in this order. */
function inOrder(db: Db, ids: string[]) {
  if (!ids.length) return [];
  const order = new Map(ids.map((id, k) => [id, k] as const));
  return db
    .select()
    .from(content_items)
    .where(inArray(content_items.content_item_id, ids))
    .all()
    .sort((a, b) => order.get(a.content_item_id)! - order.get(b.content_item_id)!);
}

export interface LibraryReviewItem {
  id: string;
  title: string;
  body: string;
  trust: string;
  facts: Array<[string, string]>;
  /** The checks on the entry's current text. */
  checks: BeforeApprove;
}

/** How many items the library review form carries at once; recording one refreshes the next batch. */
const LIBRARY_BATCH = 5;

/**
 * The library_review act's next items, in the act's own order: the top-100 target is the most-used
 * items not yet reviewed; an owner's act is the review_needed items they own.
 */
export function libraryReviewQueue(db: Db, actId: string, actorId: string): { items: LibraryReviewItem[]; total: number } {
  // D-256: Used is Responsive's count plus each bid sent since, as on the Library.
  const sent = sentSinceCached(db);
  const use = (r: { content_item_id: string; usage_count: number | null; last_used_at: string | null }) => usedOf(r, sent.get(r.content_item_id));
  const top100 = actId === "library_review:top100";
  // D-023: the recheck act walks the due answers in due order.
  const recheck = actId.startsWith("recheck_library:")
    ? rechecksDue(db).filter((i) => actId === "recheck_library:library" || i.owner_id === actorId)
    : null;
  const dueById = new Map((recheck ?? []).map((i) => [i.content_item_id, i.due] as const));
  const whyById = new Map((recheck ?? []).filter((i) => i.why).map((i) => [i.content_item_id, i.why!] as const));
  const rows = recheck
    ? inOrder(db, recheck.map((i) => i.content_item_id))
    : top100
    ? inOrder(db, topUsedRows(loadLibraryRows(db)).filter((r) => !REVIEWED.includes(r.trust)).map((r) => r.id))
    : db
        .select()
        .from(content_items)
        .where(and(eq(content_items.trust_status, "review_needed"), eq(content_items.owner_id, actorId)))
        .all()
        .sort((a, b) => use(b).total - use(a).total);
  const roster = peopleNames(db);
  const batch = rows.slice(0, LIBRARY_BATCH);
  const checks = beforeApproveMany(db, batch);
  return {
    total: rows.length,
    items: batch.map((r) => ({
      id: r.content_item_id,
      title: r.title,
      body: r.content_text_or_reference,
      trust: r.trust_status,
      checks: checks.get(r.content_item_id)!,
      facts: [
        ...(whyById.has(r.content_item_id) ? [["Why now", whyById.get(r.content_item_id)!] as [string, string]] : []),
        ...(dueById.has(r.content_item_id) && !whyById.has(r.content_item_id) ? [["Recheck due", new Date(dueById.get(r.content_item_id)!).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })] as [string, string]] : []),
        ["Used", use(r).total ? countGrouped(use(r).total, "time") : "Not yet"],
        ["Type", typeLabel(r.content_type)],
        ["Topic", r.domain_tags.length ? r.domain_tags.map(topicLabel).join(", ") : "Not tagged"],
        ["Line of business", lobText(r.line_of_business_tags)],
        ["Owner", r.owner_id ? actorName(r.owner_id, roster) : "Nobody yet"],
        ["Source", `${originLabel(r.origin)}${r.origin_ref ? ` · ${r.origin_ref}` : ""}`],
      ],
    })),
  };
}

export interface AnswerInReview {
  id: string;
  requirementId: string;
  label: string;
  ordinal: number;
  question: string;
  answer: string;
  version: number;
  status: string;
  /** Every flag that isn't green, as the chip shows it, with the claim it is about. */
  flags: Array<GovEncoding & { claim: string; detail: string }>;
  /** D-044: Jev reads the draft as committing TSI to a price, a deadline, a service level or a legal term. */
  binding: boolean;
  /** A sentence no cited source backs, as Write marks it. */
  newText: boolean;
  /** The checks have run on this version. No flags on an unchecked version means nothing yet. */
  checked: boolean;
  /** The checks are reading this version in the background right now. */
  checking: boolean;
}

const IN_REVIEW = new Set(["drafted", "needs_domain_review", "owner_review"]);

/**
 * The review_answers act's answers: the latest version per question in review, riskiest first
 * (`byRisk`): blocked and contradicted claims, then answers that commit TSI (D-044),
 * then new text, then the rest; the heaviest-scored question, then package order, breaks ties.
 */
export function answersInReview(db: Db, rfpId: string): AnswerInReview[] {
  const versions = db.select().from(response_items).where(eq(response_items.rfp_id, rfpId)).orderBy(asc(response_items.version)).all();
  const latest = new Map(versions.map((v) => [v.requirement_id, v] as const));
  const reqs = new Map(
    db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
      .from(requirements)
      .where(eq(requirements.rfp_id, rfpId))
      .all()
      .map((r) => [r.id, r] as const),
  );
  const inReview = [...latest.values()].filter((v) => IN_REVIEW.has(v.status));
  const checked = checkedVersions(db, inReview.map((v) => v.response_item_id));
  const checking = checkingIds(db, inReview.map((v) => v.response_item_id));
  const binding = committingTsi(db, inReview, (id) => reqs.get(id)?.text ?? "");
  const risk = new Map<string, RiskInput>(inReview.map((v) => [v.response_item_id, { flags: v.governance_flags, binding: binding.has(v.response_item_id), risk_score: v.risk_score, checked: checked.has(v.response_item_id) }]));
  const named = rowNamesOf(db, inReview.map((v) => v.requirement_id));
  const answers = inReview.map((v): AnswerInReview => {
    const req = reqs.get(v.requirement_id);
    return {
      id: v.response_item_id,
      requirementId: v.requirement_id,
      label: named.get(v.requirement_id) ?? req?.label ?? (req ? `#${req.ordinal + 1}` : "An answer"),
      ordinal: req?.ordinal ?? 0,
      question: rowsAsWords(req?.text ?? ""),
      answer: v.response_text,
      version: v.version,
      status: v.status,
      flags: v.governance_flags.filter((f) => f.verdict !== "green").map((f) => ({ ...encodeFlag(f), claim: f.claim_text, detail: f.kind === "trust_status" ? f.claim_text : f.detail })),
      binding: binding.has(v.response_item_id),
      newText: hasNewText(v.governance_flags),
      checked: checked.has(v.response_item_id),
      checking: checking.has(v.response_item_id),
    };
  });
  // D-114: among equal risk, the heaviest-scored question first.
  const heaviest = byWeight(scoringWeights(db, rfpId));
  return byRisk(answers, (a) => risk.get(a.id)!, (a, b) => heaviest(a.requirementId, b.requirementId) || a.ordinal - b.ordinal);
}
