import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, intake_events, portal_checklists } from "@/lib/domain/schema";
import { requirementsView, type RequirementView } from "@/lib/extract/requirements-view";
import { classificationFailures, intakeDetail } from "@/lib/intake/intake";
import { suggestedOutcome } from "@/lib/intake/outcomes";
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
