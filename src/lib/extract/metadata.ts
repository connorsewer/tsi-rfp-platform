import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { metadataExtractorTask } from "@/lib/ai-gateway/tasks/metadata-extractor";
import type { z } from "zod";
import { isContextField, METADATA_FIELD_NAMES, type ExtractedFieldSchema } from "@/lib/ai-gateway/task-schemas";
import { canStartExtraction } from "@/lib/ingest/portal-checklist";
import { submissionMethodsIn, type SubmissionMethod } from "./submission-method";
import { policy } from "@/config/policy";
import { buildDocumentContext, writeSourceReferences, type DocumentContext } from "./context";
import { checkFields, type FieldRead } from "./field-check";
import { instantOrNull, placeZone, validZone } from "@/lib/time/zone";
import { recordEvent } from "@/lib/domain/events";

/**
 * WO-extract item 2. AI-TASK-003 over the package, one `extracted_fields` row
 * per field with its citations. Nothing here sets `human_confirmed` — that is
 * `confirmField`'s job only (the human gate lives on the row).
 */

export const CAPTURED_BY = "extract.metadata";

const clip = (s: string | null, n: number) => (s && s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The only unconfirmed values that may reach `rfp_opportunities` (WO item 2). */
const AUTO_COPY_FIELDS = ["submission_deadline", "submission_timezone", "solicitation_number", "issuer_name", "submission_method"] as const;

export interface ExtractMetadataResult {
  status: "ok" | "skipped" | "cannot_complete_safely";
  reason?: string;
  ai_run_id?: string;
  fields_written: number;
  conflicting: number;
  copied_to_rfp: string[];
  context: DocumentContext | null;
  cost_usd: number | null;
}

export async function extractMetadata(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  opts: { maxChars?: number } = {},
): Promise<ExtractMetadataResult> {
  const empty = { fields_written: 0, conflicting: 0, copied_to_rfp: [], context: null, cost_usd: null };
  if (!canStartExtraction(db, rfp_id)) {
    return { status: "skipped", reason: "This RFP is closed, so its package isn't read again.", ...empty };
  }

  const context = buildDocumentContext(db, rfp_id, { maxChars: opts.maxChars });
  if (context.items.length === 0) {
    return { status: "skipped", reason: "No package text to read. Run ingest first.", ...empty };
  }

  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "extraction.run_started",
    actor_type: "system",
    actor_id: "extract.extractMetadata",
    metadata: {
      items: context.items.length,
      total_chars: context.total_chars,
      trimmed: context.trimmed,
      excluded_reference: context.excluded_reference,
      excluded_superseded: context.excluded_superseded,
    },
  });

  const run = await gateway.generate(
    metadataExtractorTask,
    { documents: context.documents, field_names: METADATA_FIELD_NAMES },
    { rfp_id, correlation_id },
  );

  if (run.output.status !== "ok" || !run.output.result) {
    return {
      status: "cannot_complete_safely",
      reason: run.output.failure?.summary ?? "The model declined to extract metadata.",
      ai_run_id: run.ai_run_id,
      ...empty,
      cost_usd: run.usage.cost_usd,
    };
  }

  const copied_to_rfp: string[] = [];
  const rfpRow = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  let conflicting = 0;
  let fields_written = 0;

  // Re-runs replace the model's own earlier rows and leave a person's confirmation alone.
  const confirmed = new Set(
    db
      .select({ field_name: extracted_fields.field_name })
      .from(extracted_fields)
      .where(and(eq(extracted_fields.rfp_id, rfp_id), eq(extracted_fields.status, "human_confirmed")))
      .all()
      .map((r) => r.field_name),
  );
  const names = run.output.result.fields.map((f) => f.field_name).filter((n) => !confirmed.has(n));
  if (names.length > 0) {
    db.delete(extracted_fields)
      .where(and(eq(extracted_fields.rfp_id, rfp_id), ne(extracted_fields.status, "human_confirmed"), inArray(extracted_fields.field_name, names)))
      .run();
  }

  // D-031: Jev reads each found value back against the passage it cites; its read replaces the extractor's own confidence.
  const toCheck = run.output.result.fields.filter((f) => !confirmed.has(f.field_name) && f.status === "found" && (f.extracted_value ?? f.normalized_value));
  const reads = await checkFields(db, gateway, rfp_id, toCheck, correlation_id);
  const accept = policy.drafting.citation_check_accept.value;
  // Only a value Jev itself read back (calibrated, against a stored passage) copies onto
  // the RFP. Without that read (no key, a failed read, no citation) the extractor's own
  // self-graded confidence never writes the record; a person confirms the field.
  const jevRead = (name: string) => {
    const r = reads.get(name);
    return r !== undefined && !r.no_source && r.calibrated;
  };

  // The zone a zone-less deadline is read in: this run's own confident read, else the RFP's (D-052).
  const zoneRaw = run.output.result.fields.find((f) => f.field_name === "submission_timezone");
  const zoneRead = zoneRaw && applyFieldRead(zoneRaw, reads.get(zoneRaw.field_name), accept);
  const zone =
    (zoneRead && !confirmed.has(zoneRead.field_name) && jevRead(zoneRead.field_name) && zoneRead.status === "found" && zoneRead.confidence >= policy.decision.field_copy_accept.value
      ? validZone(zoneRead.normalized_value ?? zoneRead.extracted_value)
      : null) ?? validZone(rfpRow?.submission_timezone);

  for (const raw of run.output.result.fields) {
    if (confirmed.has(raw.field_name)) continue;
    let field = applyFieldRead(raw, reads.get(raw.field_name), accept);
    // D-117: what the buyer says about the bid is kept only when found and read back; it is never a gap to fill.
    if (isContextField(field.field_name)) {
      if (field.status !== "found") continue;
      field = { ...field, extracted_value: clip(field.extracted_value, 600), normalized_value: clip(field.normalized_value, 300) };
    }
    // Conflicting fields keep every citation: one source_reference per citation, all ids on the row.
    const source_reference_ids = writeSourceReferences(db, field.citations, CAPTURED_BY);
    db.insert(extracted_fields)
      .values({
        rfp_id,
        field_name: field.field_name,
        extracted_value: field.extracted_value,
        normalized_value: field.normalized_value,
        confidence: field.confidence,
        status: field.status,
        source_reference_ids,
        notes: field.notes,
        ai_run_id: run.ai_run_id,
      })
      .run();
    fields_written++;
    if (field.status === "conflicting") conflicting++;

    const copyValue = field.field_name === "submission_method" ? [field.normalized_value, field.extracted_value].filter(Boolean).join(" ") || null : (field.normalized_value ?? field.extracted_value);
    const patch = jevRead(field.field_name) ? autoCopyPatch(field.field_name, copyValue, field.status, field.confidence, rfpRow && { ...rfpRow, issuer_from_crm: issuerFromCrm(db, rfp_id, rfpRow.issuer_name) }, zone) : null;
    if (patch) {
      db.update(rfp_opportunities).set({ ...patch, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
      copied_to_rfp.push(field.field_name);
    }
  }

  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "extraction.field_recorded",
    actor_type: "system",
    actor_id: "extract.extractMetadata",
    metadata: { fields_written, conflicting, copied_to_rfp, ai_run_id: run.ai_run_id },
  });

  return { status: "ok", ai_run_id: run.ai_run_id, fields_written, conflicting, copied_to_rfp, context, cost_usd: run.usage.cost_usd };
}

/**
 * D-247. Nikki logs an RFP in the CRM first, so its client name often arrives from there in a
 * hurry ("Florida Atlantic Univ"). The name is the CRM's when it matches the record's Client /
 * Prospect Name and no person has edited the RFP's issuer since.
 */
function issuerFromCrm(db: Db, rfp_id: string, issuer: string): boolean {
  const crm = db.select({ row: zoho_rfp_records.row }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get()?.row?.["Client / Prospect Name"]?.trim();
  if (!crm || crm.toLowerCase() !== issuer.trim().toLowerCase()) return false;
  const edited = db
    .select({ n: sql<number>`1` })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "rfp.details_edited"), sql`json_extract(${workflow_events.metadata}, '$.after.issuer_name') is not null`))
    .get();
  return !edited;
}

type ExtractedField = z.infer<typeof ExtractedFieldSchema>;

/**
 * D-031. Jev's "supports" probability becomes the field's confidence, so the 0.8 auto-copy line
 * reads a calibrated number. A cited passage that contradicts the value at the accept line
 * turns the field ambiguous, which sorts it to the top of Package › Fields for a person.
 */
function applyFieldRead(field: ExtractedField, read: FieldRead | undefined, accept: number): ExtractedField {
  if (!read) return field;
  if (read.no_source) {
    // Nothing stored at the cited place: the value waits for a person instead of copying itself.
    const note = "No stored passage sits where this value is cited; confirm it against the document.";
    return { ...field, confidence: Math.min(field.confidence, policy.decision.field_copy_accept.value - 0.01), notes: field.notes ? `${field.notes} ${note}` : note };
  }
  if (read.contradicts >= accept) {
    const note = `The cited passage contradicts this value (${read.contradicts.toFixed(2)}${read.calibrated ? "" : ", estimated"}).`;
    return { ...field, status: "ambiguous", confidence: read.supports, notes: field.notes ? `${field.notes} ${note}` : note };
  }
  return { ...field, confidence: read.supports };
}

/**
 * The 0.8-and-`found` rule. Anything else is left for a human to confirm —
 * including a conflicting deadline, which stays visible on the extraction page
 * with every citation (vault WO-004 acceptance).
 */
function autoCopyPatch(
  field_name: string,
  value: string | null,
  status: string,
  confidence: number,
  rfpRow: { issuer_name: string; submission_method: string[]; issuer_from_crm?: boolean } | undefined,
  zone: string | null,
): Partial<{ submission_deadline: string; submission_timezone: string; solicitation_number: string; issuer_name: string; submission_method: SubmissionMethod[] }> | null {
  if (status !== "found" || confidence < policy.decision.field_copy_accept.value) return null;
  if (!value || !value.trim()) return null;
  if (!(AUTO_COPY_FIELDS as readonly string[]).includes(field_name)) return null;

  if (field_name === "submission_deadline") {
    const iso = isoOrNull(value, zone);
    return iso ? { submission_deadline: iso } : null;
  }
  if (field_name === "submission_timezone") return { submission_timezone: value.trim() };
  if (field_name === "solicitation_number") return { solicitation_number: value.trim() };
  // Issuer is only filled when the row has nothing: intake's typed value wins. D-247: so does a
  // person's edit, but a name only copied from the CRM record gives way to the RFP's own.
  if (field_name === "issuer_name") {
    const current = rfpRow?.issuer_name?.trim() ?? "";
    return current.length === 0 || (rfpRow?.issuer_from_crm && current !== value.trim()) ? { issuer_name: value.trim() } : null;
  }
  // D-151: how it is submitted fills an empty column only, and only when the words say it plainly.
  if (field_name === "submission_method") {
    if ((rfpRow?.submission_method ?? []).length > 0) return null;
    const methods = submissionMethodsIn(value);
    return methods.length > 0 ? { submission_method: methods } : null;
  }
  return null;
}

/**
 * A deadline as an ISO instant, or null when the text is not a whole, real date and time.
 * A wall clock with no offset is read in `zone` (D-052; kept the zone beside
 * it in `submission_timezone`, but every reader then read it in the server's zone).
 */
export function isoOrNull(value: string, zone?: string | null): string | null {
  // "2026-10-30 14:00 (Pacific Time)": a zone the model wrote after the time, read as the zone when a clock can read it.
  const m = /^(.*\d)\s*\(([^()]+)\)\s*$/.exec(value.trim());
  if (m && validZone(m[2])) return instantOrNull(m[1], m[2]);
  // "2026-10-21 14:00 Central Standard Time (Regina local time)": text after the clock is read only when it names a
  // place, which settles the zone. A bare "14:00 CST" stays refused (D-052): Saskatchewan's CST isn't Chicago's.
  const w = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?)\s+([^\d\s].*)$/.exec(value.trim());
  if (w && placeZone(w[2])) return instantOrNull(w[1], placeZone(w[2]));
  return instantOrNull(value, zone);
}
