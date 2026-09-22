import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import {
  outcome_records, package_items, required_artifacts, requirements, response_items,
  rfp_opportunities, submission_authorizations, submission_receipts,
} from "@/lib/domain/schema";
import { exportDir, recordEvent } from "./paths";

/**
 * WO-export item 4. The submission record: what is still missing, the
 * authorization a person signs, the receipt they capture, and the outcome.
 * BR-019 and AGENTS.md rule 12: this app never submits. Every row here names
 * the human who made the call.
 */

export interface ChecklistItem {
  key: string;
  label: string;
  ok: boolean;
  /** A blocking item that is not ok refuses an authorization unless a condition explains it. */
  blocking: boolean;
  detail: string;
}

export function submissionChecklist(db: Db, rfp_id: string): ChecklistItem[] {
  const questions = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  // A requirement counts as approved only when its latest version is (day-2 E2).
  const latestByReq = new Map<string, { version: number; status: string }>();
  for (const r of db.select({ requirement_id: response_items.requirement_id, version: response_items.version, status: response_items.status }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()) {
    if ((latestByReq.get(r.requirement_id)?.version ?? 0) < r.version) latestByReq.set(r.requirement_id, r);
  }
  const approved = new Set([...latestByReq.entries()].filter(([, r]) => r.status === "approved").map(([id]) => id));
  const open = questions.filter((q) => !approved.has(q.requirement_id));

  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  const missingArtifacts = artifacts.filter((a) => !a.provided);

  const items = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const byType = (document_type: string) => items.filter((i) => i.document_type === document_type);
  const pricing = byType("pricing_form");
  const signed = byType("submission_form");

  const auth = latestAuthorization(db, rfp_id);
  const receipt = latestReceipt(db, rfp_id);

  return [
    {
      key: "questions_approved",
      label: "Every question is approved",
      ok: questions.length > 0 && open.length === 0,
      blocking: true,
      detail:
        questions.length === 0
          ? "No questions have been extracted yet, so there is nothing to approve."
          : open.length === 0
            ? `All ${questions.length} questions are approved.`
            : `${open.length} of ${questions.length} questions have no approved answer.`,
    },
    {
      key: "required_artifacts",
      label: "Required artifacts are provided",
      ok: missingArtifacts.length === 0,
      blocking: true,
      detail:
        artifacts.length === 0
          ? "No required artifacts were extracted. Check the solicitation before you rely on this."
          : missingArtifacts.length === 0
            ? `All ${artifacts.length} artifacts are provided.`
            : `Still missing: ${missingArtifacts.map((a) => a.name).join(", ")}.`,
    },
    {
      key: "pricing_form",
      label: "The pricing form is in the package",
      ok: pricing.length > 0,
      blocking: true,
      detail: pricing.length > 0 ? pricing.map((p) => p.original_filename ?? p.normalized_display_name).join(", ") : "No package item is marked as a pricing form.",
    },
    {
      key: "signed_forms",
      label: "The signed forms are in the package",
      ok: signed.length > 0,
      blocking: true,
      detail: signed.length > 0 ? signed.map((s) => s.original_filename ?? s.normalized_display_name).join(", ") : "No package item is marked as a submission form.",
    },
    {
      key: "authorization",
      label: "A person authorized the submission",
      ok: auth !== undefined,
      blocking: false,
      detail: auth ? `Authorized by ${auth.authorized_by} on ${auth.authorized_at}.` : "Nobody has authorized this submission yet.",
    },
    {
      key: "receipt",
      label: "A receipt is on the record",
      ok: receipt !== undefined,
      blocking: false,
      detail: receipt ? `${receipt.confirmation_type.replace(/_/g, " ")} captured by ${receipt.submitted_by}.` : "No receipt has been captured yet.",
    },
  ];
}

export function latestAuthorization(db: Db, rfp_id: string) {
  return db.select().from(submission_authorizations).where(eq(submission_authorizations.rfp_id, rfp_id)).orderBy(desc(submission_authorizations.authorized_at)).get();
}
export function latestReceipt(db: Db, rfp_id: string) {
  return db.select().from(submission_receipts).where(eq(submission_receipts.rfp_id, rfp_id)).orderBy(desc(submission_receipts.submitted_at)).get();
}
export function latestOutcome(db: Db, rfp_id: string) {
  return db.select().from(outcome_records).where(eq(outcome_records.rfp_id, rfp_id)).orderBy(desc(outcome_records.confirmed_at)).get();
}

/** sha256 over the export files' own checksums: the package version this authorization covers. */
export function packageChecksum(rfp_id: string): { checksum: string; files: string[] } {
  const dir = exportDir(rfp_id);
  const files = fs.readdirSync(dir).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort();
  const digest = crypto.createHash("sha256");
  for (const name of files) digest.update(`${name}:${crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex")}\n`);
  return { checksum: digest.digest("hex"), files };
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface AuthorizeInput {
  rfp_id: string;
  authorized_by: string;
  submission_method: (typeof E.SUBMISSION_METHOD)[number];
  conditions: string[];
  package_version: string;
}

/**
 * Always a person (BR-017, BR-019). An unmet blocking item refuses the
 * authorization; the way past it is to write down why, not to click again.
 */
export function authorizeSubmission(db: Db, input: AuthorizeInput): Result<typeof submission_authorizations.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.authorized_by.trim()) return { ok: false, error: "Name the person authorizing this submission." };

  const conditions = input.conditions.map((c) => c.trim()).filter(Boolean);
  const unmet = submissionChecklist(db, input.rfp_id).filter((i) => i.blocking && !i.ok);
  if (unmet.length > 0 && conditions.length === 0) {
    return {
      ok: false,
      error: `${unmet.length} ${unmet.length === 1 ? "item is" : "items are"} not met: ${unmet.map((i) => i.label.toLowerCase()).join("; ")}. Record a condition explaining why you are authorizing anyway.`,
    };
  }

  const { checksum, files } = packageChecksum(input.rfp_id);
  const row = db
    .insert(submission_authorizations)
    .values({
      rfp_id: input.rfp_id,
      package_version: input.package_version,
      package_checksum: checksum,
      submission_method: input.submission_method,
      authorized_by: input.authorized_by.trim(),
      conditions,
    })
    .returning()
    .get();

  // ponytail: the state moves from wherever it is. The review module owns getting it to final QA.
  db.update(rfp_opportunities).set({ lifecycle_state: "submission_ready", submission_state: "authorized" }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "submission.authorized",
    actor_id: row.authorized_by,
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: "submission_ready",
    reason: conditions.join("; ") || null,
    related_object_type: "submission_authorization",
    related_object_id: row.submission_authorization_id,
    metadata: { package_checksum: checksum, export_files: files, submission_method: row.submission_method, unmet_items: unmet.map((i) => i.key), conditions },
  });
  return { ok: true, value: row };
}

export interface ReceiptInput {
  rfp_id: string;
  submitted_by: string;
  submission_method: (typeof E.SUBMISSION_METHOD)[number];
  confirmation_type: (typeof E.CONFIRMATION_TYPE)[number];
  confirmation_identifier?: string;
  evidence_references: string[];
  submitted_at?: string;
}

/** Evidence of a submission a person made elsewhere. Nothing is sent from here. */
export function recordReceipt(db: Db, input: ReceiptInput): Result<typeof submission_receipts.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.submitted_by.trim()) return { ok: false, error: "Name the person who submitted it." };
  if (!latestAuthorization(db, input.rfp_id)) return { ok: false, error: "Authorize the submission first. A receipt without an authorization has nothing to point at." };

  const identifier = input.confirmation_identifier?.trim() || null;
  const row = db
    .insert(submission_receipts)
    .values({
      rfp_id: input.rfp_id,
      submitted_at: input.submitted_at ?? new Date().toISOString(),
      submission_method: input.submission_method,
      submitted_by: input.submitted_by.trim(),
      confirmation_type: input.confirmation_type,
      confirmation_identifier: identifier,
      evidence_references: input.evidence_references.map((e) => e.trim()).filter(Boolean),
      delivery_status: identifier ? "submitted" : "unknown",
    })
    .returning()
    .get();

  // submission_ready -> submitted -> awaiting_outcome, in one write. The event keeps both ends.
  db.update(rfp_opportunities)
    .set({ lifecycle_state: "awaiting_outcome", submission_state: identifier ? "confirmed" : "submitted_unconfirmed" })
    .where(eq(rfp_opportunities.rfp_id, input.rfp_id))
    .run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "submission.receipt_recorded",
    actor_id: row.submitted_by,
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: "awaiting_outcome",
    related_object_type: "submission_receipt",
    related_object_id: row.submission_receipt_id,
    metadata: { through_state: "submitted", confirmation_type: row.confirmation_type, confirmation_identifier: identifier, evidence_references: row.evidence_references },
  });
  return { ok: true, value: row };
}

export interface OutcomeInput {
  rfp_id: string;
  deal_status: string | null;
  rfp_disposition: string | null;
  final_outcome?: (typeof E.FINAL_OUTCOME)[number];
  outcome_reason?: string;
  confirmed_by: string;
  client_feedback?: string;
}

const CLOSED_STATE: Partial<Record<(typeof E.FINAL_OUTCOME)[number], (typeof E.RFP_LIFECYCLE_STATE)[number]>> = {
  won: "won_closed",
  lost: "lost_closed",
  withdrawn: "withdrawn_closed",
  cancelled: "cancelled_closed",
};

/** Zoho's deal stage and our disposition read as the same five words once you strip the wording around them. */
function normalizeOutcome(value: string | null): (typeof E.FINAL_OUTCOME)[number] | null {
  if (!value) return null;
  const v = value.toLowerCase();
  if (/\bwon\b|\bwin\b|awarded/.test(v)) return "won";
  if (/\blost\b|\bloss\b|not award|unsuccessful/.test(v)) return "lost";
  if (/withdraw/.test(v)) return "withdrawn";
  if (/cancel/.test(v)) return "cancelled";
  if (/no decision|no award|pending/.test(v)) return "no_decision";
  return null;
}

/**
 * BR-010 and AGENTS.md rule 12: when Zoho's deal and our disposition disagree,
 * the record says `mismatch` and stops. Resolving it is a form a person submits.
 */
export function recordOutcome(db: Db, input: OutcomeInput): Result<typeof outcome_records.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.confirmed_by.trim()) return { ok: false, error: "Name the person confirming this outcome." };

  const deal = normalizeOutcome(input.deal_status);
  const disposition = normalizeOutcome(input.rfp_disposition);
  const reconciliation_status: (typeof E.RECONCILIATION_STATUS)[number] =
    deal && disposition ? (deal === disposition ? "aligned" : "mismatch") : "pending_confirmation";
  const final_outcome = input.final_outcome ?? (reconciliation_status === "aligned" ? deal! : "unknown");

  const row = db
    .insert(outcome_records)
    .values({
      rfp_id: input.rfp_id,
      deal_status: input.deal_status,
      rfp_disposition: input.rfp_disposition,
      reconciliation_status,
      final_outcome,
      outcome_reason: input.outcome_reason ?? null,
      confirmed_by: input.confirmed_by.trim(),
      confirmed_at: new Date().toISOString(),
      client_feedback: input.client_feedback ?? null,
    })
    .returning()
    .get();

  const closed = reconciliation_status === "aligned" ? CLOSED_STATE[final_outcome] : undefined;
  if (closed) db.update(rfp_opportunities).set({ lifecycle_state: closed }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "outcome.recorded",
    actor_id: input.confirmed_by.trim(),
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: closed ?? rfp.lifecycle_state,
    reason: input.outcome_reason ?? null,
    related_object_type: "outcome_record",
    related_object_id: row.outcome_record_id,
    metadata: { deal_status: input.deal_status, rfp_disposition: input.rfp_disposition, reconciliation_status, final_outcome },
  });
  return { ok: true, value: row };
}
