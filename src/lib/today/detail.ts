import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { beforeApproveMany, type BeforeApprove } from "@/lib/library/before-approve";
import { content_items, extracted_fields, intake_events, people, portal_checklists, requirements, response_items } from "@/lib/domain/schema";
import { encodeFlag, type GovEncoding } from "@/components/tsi/governance-map";
import { lobText, originLabel, topicLabel, typeLabel } from "@/components/library/labels";
import { requirementsView, type RequirementView } from "@/lib/extract/requirements-view";
import { classificationFailures, intakeDetail } from "@/lib/intake/intake";
import { suggestedOutcome } from "@/lib/intake/outcomes";
import { actorName } from "@/lib/shell/people";
import { rechecksDue } from "@/lib/library/review-cadence";
import { storedBinding } from "@/lib/review/binding";
import { checkedVersions } from "@/lib/governance/run";
import { policy } from "@/config/policy";
import { REVIEWED } from "./acts";
import { CRITICAL_FIELDS, fieldLabel } from "./fields";

/** Read-only loaders for the forms the Today detail pane renders inline (WO-UI-06). */

export interface OpenField {
  id: string;
  name: string;
  label: string;
  status: "missing" | "ambiguous" | "conflicting";
  extracted: string | null;
  critical: boolean;
}

export interface FieldsDetail {
  open: OpenField[];
  settled: number;
  confirmedBy: Map<string, number>;
}

/** The latest row per field; open ones in extraction order, plus how many are already settled and by whom. */
export function confirmFieldsDetail(db: Db, rfpId: string): FieldsDetail {
  const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfpId)).orderBy(asc(extracted_fields.created_at)).all();
  const latest = new Map(rows.map((r) => [r.field_name, r] as const));
  const open: OpenField[] = [];
  let settled = 0;
  const confirmedBy = new Map<string, number>();
  for (const r of latest.values()) {
    if (r.status === "missing" || r.status === "ambiguous" || r.status === "conflicting") {
      open.push({ id: r.extracted_field_id, name: r.field_name, label: fieldLabel(r.field_name), status: r.status, extracted: r.extracted_value, critical: CRITICAL_FIELDS.has(r.field_name) });
    } else {
      settled += 1;
      if (r.confirmed_by) confirmedBy.set(r.confirmed_by, (confirmedBy.get(r.confirmed_by) ?? 0) + 1);
    }
  }
  return { open, settled, confirmedBy };
}

export interface AttestDefaults {
  portal_name: string | null;
  portal_url: string | null;
  checks: Record<string, boolean>;
  package_complete: boolean;
  known_gaps: string[];
  access_blockers: string[];
}

/** The last checklist on file, so a second attestation starts from the first. */
export function attestDefaults(db: Db, rfpId: string): AttestDefaults | null {
  const row = db.select().from(portal_checklists).where(and(eq(portal_checklists.rfp_id, rfpId))).orderBy(desc(portal_checklists.attested_at)).get();
  if (!row) return null;
  return {
    portal_name: row.portal_name,
    portal_url: row.portal_url,
    checks: {
      downloadable_files_checked: row.downloadable_files_checked,
      questionnaire_sections_checked: row.questionnaire_sections_checked,
      upload_sections_checked: row.upload_sections_checked,
      q_and_a_checked: row.q_and_a_checked,
      addenda_checked: row.addenda_checked,
      submission_instructions_checked: row.submission_instructions_checked,
      non_downloadable_content_captured: row.non_downloadable_content_captured,
      hidden_tabs_or_sections_checked: row.hidden_tabs_or_sections_checked,
      character_limits_checked: row.character_limits_checked,
    },
    package_complete: row.package_complete,
    known_gaps: row.known_gaps,
    access_blockers: row.access_blockers,
  };
}

export interface IntakeQueueItem {
  id: string;
  subject: string;
  received: string;
  channel: string;
  sender: string | null;
  senderEmail: string | null;
  portal: string | null;
  files: string[];
  notes: string | null;
  /** The classifier's reading, when it ran and the provider answered. */
  classification: string | null;
  rationale: string | null;
  confidence: number | null;
  suggestedOutcome: string | null;
  suggestedLob: string | null;
  duplicateOf: string | null;
  /** Prefill for Convert to RFP, the Intake page's own defaults. */
  convert: { rfp_name: string; issuer_name: string };
}

/** Every unclassified intake row, oldest first: the classify_intake act's queue. */
export function intakeQueue(db: Db): IntakeQueueItem[] {
  const rows = db.select().from(intake_events).where(eq(intake_events.state, "received")).orderBy(asc(intake_events.received_datetime)).all();
  const failures = classificationFailures(db);
  return rows.map((r) => {
    const detail = intakeDetail(db, r.intake_event_id);
    const read = r.classification !== "unclassified" && !failures.has(r.intake_event_id);
    return {
      id: r.intake_event_id,
      subject: r.subject_line ?? "No subject",
      received: r.received_datetime,
      channel: r.source_channel,
      sender: r.sender_name,
      senderEmail: r.sender_email,
      portal: r.portal_name,
      files: detail.files.map((f) => f.original_filename),
      notes: detail.notes,
      classification: read ? r.classification : null,
      rationale: read ? r.recommendation_rationale : null,
      confidence: read ? r.recommendation_confidence : null,
      suggestedOutcome: read ? suggestedOutcome(r.recommended_action) : null,
      suggestedLob: read ? r.recommended_line_of_business : null,
      duplicateOf: r.duplicate_of_intake_event_id,
      convert: { rfp_name: r.subject_line ?? "", issuer_name: r.sender_name ?? r.source_name ?? "" },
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

export interface LibraryReviewItem {
  id: string;
  title: string;
  body: string;
  trust: string;
  facts: Array<[string, string]>;
  /** Audit A-02: the checks on the entry's current text. */
  checks: BeforeApprove;
}

/** How many items the library review form carries at once; recording one refreshes the next batch. */
const LIBRARY_BATCH = 5;

/**
 * The library_review act's next items, in the act's own order: the top-100 target is the most-used
 * items not yet reviewed; an owner's act is the review_needed items they own.
 */
export function libraryReviewQueue(db: Db, actId: string, actorId: string): { items: LibraryReviewItem[]; total: number } {
  const top100 = actId === "library_review:top100";
  // D-023: the recheck act walks the due answers in due order.
  const recheck = actId.startsWith("recheck_library:")
    ? rechecksDue(db).filter((i) => actId === "recheck_library:library" || i.owner_id === actorId)
    : null;
  const dueById = new Map((recheck ?? []).map((i) => [i.content_item_id, i.due] as const));
  const whyById = new Map((recheck ?? []).filter((i) => i.why).map((i) => [i.content_item_id, i.why!] as const));
  const order = new Map((recheck ?? []).map((i, k) => [i.content_item_id, k] as const));
  const rows = recheck
    ? recheck.length
      ? db
          .select()
          .from(content_items)
          .where(inArray(content_items.content_item_id, recheck.map((i) => i.content_item_id)))
          .all()
          .sort((a, b) => order.get(a.content_item_id)! - order.get(b.content_item_id)!)
      : []
    : top100
    ? db
        .select()
        .from(content_items)
        .orderBy(sql`coalesce(${content_items.usage_count}, 0) desc`)
        .limit(100)
        .all()
        .filter((r) => !REVIEWED.includes(r.trust_status))
    : db
        .select()
        .from(content_items)
        .where(and(eq(content_items.trust_status, "review_needed"), eq(content_items.owner_id, actorId)))
        .orderBy(sql`coalesce(${content_items.usage_count}, 0) desc`)
        .all();
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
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
        ["Used", r.usage_count ? `${r.usage_count} ${r.usage_count === 1 ? "time" : "times"}` : "Not yet"],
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
  /** Audit W-01: the checks have run on this version. No flags on an unchecked version means nothing yet. */
  checked: boolean;
}

const IN_REVIEW = new Set(["drafted", "needs_domain_review", "owner_review"]);

/**
 * The review_answers act's answers: the latest version per question, in review, checked clean
 * ones first, then unchecked, then flagged; within each, the ones that commit TSI first (D-044); then package order.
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
  const accept = policy.drafting.binding_accept.value;
  const checked = checkedVersions(db, inReview.map((v) => v.response_item_id));
  const binding = storedBinding(
    db,
    inReview.map((v) => ({
      key: v.response_item_id,
      requirement: reqs.get(v.requirement_id)?.text ?? "",
      answers: versions.filter((x) => x.requirement_id === v.requirement_id).map((x) => x.response_text).reverse(),
    })),
  );
  return inReview
    .map((v) => {
      const req = reqs.get(v.requirement_id);
      return {
        id: v.response_item_id,
        requirementId: v.requirement_id,
        label: req?.label ?? (req ? `#${req.ordinal + 1}` : "An answer"),
        ordinal: req?.ordinal ?? 0,
        question: req?.text ?? "",
        answer: v.response_text,
        version: v.version,
        status: v.status,
        flags: v.governance_flags.filter((f) => f.verdict !== "green").map((f) => ({ ...encodeFlag(f), claim: f.claim_text, detail: f.detail })),
        binding: (binding.get(v.response_item_id) ?? 0) >= accept,
        checked: checked.has(v.response_item_id),
      };
    })
    .sort((a, b) => rank(a) - rank(b) || Number(b.binding) - Number(a.binding) || a.ordinal - b.ordinal);
}

/** Checked and clean first, then not yet checked, then flagged. */
function rank(a: AnswerInReview): number {
  return a.flags.length > 0 ? 2 : a.checked ? 0 : 1;
}
