import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import * as E from "@/lib/domain/enums";
import { entityForLine } from "@/lib/rfp/entity";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { intakeClassifierTask, type IntakeClassifierInput } from "@/lib/ai-gateway/tasks/intake-classifier";
import { policy } from "@/config/policy";
import { applyTriage, triageRead } from "./triage-judge";
import { addPackageItems, type AddPackageItemFile } from "@/lib/ingest/store";
import { READABLE } from "@/lib/ingest/add-files";
import { extractText } from "@/lib/ingest/extract-text";
import { pathInside, safeFileName } from "@/lib/ingest/file-name";
import { endOfDayOrNull } from "@/lib/time/zone";
import type { PortalPackage } from "@/lib/portals/types";
import { gateRfpNotPursued } from "@/lib/rfp/pursued";

/**
 * WO-command-center item 1. Intake is the stage before an RFP exists: something
 * arrives, the system classifies it, a person decides, and only a person's
 * decision creates an RFP record. Vault WO-003, state_machine.yaml intake,
 * BR-001 (nothing is closed without a reason), BR-020.
 *
 * Nothing here reads a mailbox or a portal. Events come from a manual upload, a
 * seeded demo row, or the mailbox feed in ./mailbox (which calls createIntakeEvent).
 */

export type IntakeEventRow = typeof intake_events.$inferSelect;

/**
 * Files staged before conversion live here; conversion copies them into the package store.
 * Read at call time, not import time, so a test or selfcheck that sets INTAKE_STAGE_DIR
 * after importing this module still stages into its scratch directory.
 */
function stageDir(): string {
  return process.env.INTAKE_STAGE_DIR ?? path.join("data", "intake");
}

export interface StagedFile {
  original_filename: string;
  source_type: (typeof E.PACKAGE_SOURCE_TYPE)[number];
  /** Path under data/intake/<intake_event_id>/. */
  path: string;
  checksum: string;
  size_bytes: number;
}

export interface CreateIntakeEventInput {
  source_channel: (typeof E.INTAKE_SOURCE_CHANNEL)[number];
  source_name?: string | null;
  sender?: { name?: string | null; email?: string | null } | null;
  subject?: string | null;
  /** Where the original message lives, e.g. an email's Message-ID. The mailbox feed dedupes on it. */
  raw_message_reference?: string | null;
  portal?: { name?: string | null; url?: string | null } | null;
  /** What the person typed about the item. Classification input; kept on the created event. */
  notes?: string | null;
  files?: Array<{ original_filename: string; buffer: Buffer; source_type?: (typeof E.PACKAGE_SOURCE_TYPE)[number] }>;
  received_datetime?: string;
  actor_id?: string;
  actor_type?: (typeof E.ACTOR_TYPE)[number];
  correlation_id?: string;
  /** Seeded rows carry this so the queue can label them. */
  demo?: boolean;
  /** D-143: a watched portal notice's package (why it came in, why it may fit). */
  portal_package?: PortalPackage;
}

/**
 * The `intake_events` row plus its `intake_event.created` event. Notes and staged
 * files ride in the event's `metadata` — the schema has no column for either, and
 * an append-only event is the right home for both (AGENTS.md rule 7).
 */
export function createIntakeEvent(db: Db, input: CreateIntakeEventInput): IntakeEventRow {
  const intake_event_id = crypto.randomUUID();
  const correlation_id = input.correlation_id ?? `intake-${intake_event_id}`;
  const staged: StagedFile[] = [];

  for (const given of input.files ?? []) {
    const file = { ...given, original_filename: safeFileName(given.original_filename) };
    const dest = pathInside(path.join(stageDir(), intake_event_id), file.original_filename);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.buffer);
    staged.push({
      original_filename: file.original_filename,
      source_type: file.source_type ?? "manual_upload",
      path: dest,
      checksum: crypto.createHash("sha256").update(file.buffer).digest("hex"),
      size_bytes: file.buffer.length,
    });
  }

  const row = db
    .insert(intake_events)
    .values({
      intake_event_id,
      received_datetime: input.received_datetime ?? new Date().toISOString(),
      source_channel: input.source_channel,
      source_name: input.source_name ?? null,
      sender_name: input.sender?.name ?? null,
      sender_email: input.sender?.email ?? null,
      subject_line: input.subject ?? null,
      raw_message_reference: input.raw_message_reference ?? null,
      portal_name: input.portal?.name ?? null,
      portal_url: input.portal?.url ?? null,
      state: "received",
      classification: "unclassified",
      human_review_required: true,
    })
    .returning()
    .get();

  db.insert(workflow_events)
    .values({
      correlation_id,
      intake_event_id,
      event_type: "intake_event.created",
      new_state: "received",
      actor_type: input.actor_type ?? "user",
      actor_id: input.actor_id ?? "intake.createIntakeEvent",
      related_object_type: "intake_event",
      related_object_id: intake_event_id,
      metadata: { notes: input.notes ?? null, files: staged, demo: input.demo === true, ...(input.portal_package ? { portal: input.portal_package } : {}) },
    })
    .run();

  return row;
}

/** The created event's metadata, which is where notes and staged files live. */
export function intakeDetail(db: Db, intake_event_id: string): { notes: string | null; files: StagedFile[]; demo: boolean; portal: PortalPackage | null } {
  const created = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.created")))
    .get();
  const meta = (created?.metadata ?? {}) as { notes?: string | null; files?: StagedFile[]; demo?: boolean; portal?: PortalPackage };
  return { notes: meta.notes ?? null, files: meta.files ?? [], demo: meta.demo === true, portal: meta.portal ?? null };
}

/**
 * One staged file, found by its checksum, for reading before anyone converts the item. Only a
 * path the stage directory holds is returned, never one built from the request; null when the
 * item has no such file or it is gone from disk.
 */
export function stagedFile(db: Db, intake_event_id: string, checksum: string): (StagedFile & { abs: string }) | null {
  const file = intakeDetail(db, intake_event_id).files.find((f) => f.checksum === checksum);
  if (!file) return null;
  const root = path.resolve(stageDir(), intake_event_id);
  const abs = path.resolve(file.path);
  if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) return null;
  return { ...file, abs };
}

/**
 * The documents a watched portal lists with its notice, as links a person can open. The watch
 * never downloads them (D-143), so they stay on the portal. A link's own file name labels it when
 * it has one; SAM.gov's end in "/download", so those read "Document 1", "Document 2".
 */
export function portalDocuments(portal: PortalPackage | null): Array<{ url: string; label: string }> {
  return (portal?.documents ?? []).flatMap((raw, i) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return [];
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return [];
    url.searchParams.delete("api_key"); // a portal key never rides along in a link we show
    const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
    let name = "";
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
    return [{ url: url.toString(), label: /\.[a-z0-9]{2,5}$/i.test(name) ? name : `Document ${i + 1}` }];
  });
}

// ------------------------------------------------------------- classify

export type ClassifyIntakeResult =
  | { status: "ok"; row: IntakeEventRow; ai_run_id: string }
  | { status: "cannot_complete_safely"; row: IntakeEventRow; message: string; ai_run_id: string }
  /** The provider is unreachable, out of credit, or past its ceiling. The manual path stays open. */
  | { status: "unavailable"; row: IntakeEventRow; message: string };

export const CLASSIFICATION_UNAVAILABLE = "Classification unavailable, review manually";

/** Plain text only. A PDF or DOCX needs ingest's extractor, which needs an RFP to hang off. */
export function stagedText(files: StagedFile[], limit: number): string {
  let out = "";
  for (const file of files) {
    if (!/\.(txt|md|csv|json)$/i.test(file.original_filename)) continue;
    try {
      out += (out ? "\n" : "") + fs.readFileSync(file.path, "utf8");
    } catch {
      continue;
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/**
 * AI-TASK-001 over the subject, the notes and the first 3,000 characters of any
 * attached text. `human_review_required` is forced true whatever the model says:
 * routing is a human decision in the demo (AGENTS.md rule 12).
 *
 * A provider failure is a state, not a crash. The row stays `received` and
 * unclassified, the attempt is recorded, and the UI keeps the review form.
 */
export async function classifyIntake(db: Db, gateway: AiGateway, intake_event_id: string, correlation_id: string): Promise<ClassifyIntakeResult> {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) throw new Error(`classifyIntake: no intake event ${intake_event_id}`);

  const detail = intakeDetail(db, intake_event_id);
  const body = [row.subject_line ? `Subject: ${row.subject_line}` : null, detail.notes ? `Notes: ${detail.notes}` : null, stagedText(detail.files, 3000)]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 3000 + 512);

  const others = db
    .select({ id: intake_events.intake_event_id, subject: intake_events.subject_line, sender_email: intake_events.sender_email })
    .from(intake_events)
    .where(ne(intake_events.intake_event_id, intake_event_id))
    .orderBy(desc(intake_events.received_datetime))
    .limit(25)
    .all();

  const input: IntakeClassifierInput = {
    message: { source_object_type: "intake_event", source_object_id: intake_event_id, text: body },
    attachment_names: detail.files.map((f) => f.original_filename),
    known_line_of_business: E.LINE_OF_BUSINESS,
    known_intake_candidates: others,
  };

  // D-035: Jev reads the labels beside the written read. It never throws; null means no read.
  const triage = triageRead(gateway, body, { correlation_id });
  let run;
  try {
    run = await gateway.generate(intakeClassifierTask, input, { rfp_id: null, correlation_id });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    db.insert(workflow_events)
      .values({
        correlation_id,
        intake_event_id,
        event_type: "intake_event.classified",
        actor_type: "system",
        actor_id: "intake.classifyIntake",
        reason: CLASSIFICATION_UNAVAILABLE,
        related_object_type: "intake_event",
        related_object_id: intake_event_id,
        metadata: { status: "provider_unavailable", error: message },
      })
      .run();
    return { status: "unavailable", row, message };
  }

  const { output } = run;
  if (output.status !== "ok" || !output.result) {
    const message = output.failure?.summary ?? "The model declined to classify this item.";
    const updated = db
      .update(intake_events)
      .set({ classification: "needs_owner_review", recommended_action: "urgent_review", human_review_required: true, ai_run_id: run.ai_run_id, updated_at: new Date().toISOString() })
      .where(eq(intake_events.intake_event_id, intake_event_id))
      .returning()
      .get();
    db.insert(workflow_events)
      .values({
        correlation_id,
        intake_event_id,
        event_type: "intake_event.classified",
        actor_type: "system",
        actor_id: "intake.classifyIntake",
        reason: message,
        related_object_type: "ai_run",
        related_object_id: run.ai_run_id,
        metadata: { status: output.status, reason_code: output.failure?.reason_code ?? null },
      })
      .run();
    return { status: "cannot_complete_safely", row: updated, message, ai_run_id: run.ai_run_id };
  }

  const r = output.result;
  const read = await triage;
  const labels = applyTriage(r, read, policy.intake.triage_accept.value);
  const rationale = labels.note ? `${r.recommendation_rationale} ${labels.note}` : r.recommendation_rationale;
  const updated = db
    .update(intake_events)
    .set({
      state: "classified",
      classification: labels.classification,
      recommended_action: labels.recommended_action,
      recommended_line_of_business: labels.recommended_line_of_business,
      recommendation_confidence: labels.recommendation_confidence,
      recommendation_rationale: rationale,
      human_review_required: true,
      ai_run_id: run.ai_run_id,
      updated_at: new Date().toISOString(),
    })
    .where(eq(intake_events.intake_event_id, intake_event_id))
    .returning()
    .get();

  db.insert(workflow_events)
    .values({
      correlation_id,
      intake_event_id,
      event_type: "intake_event.classified",
      previous_state: row.state,
      new_state: "classified",
      actor_type: "system",
      actor_id: "intake.classifyIntake",
      reason: rationale,
      related_object_type: "ai_run",
      related_object_id: run.ai_run_id,
      metadata: {
        classification: labels.classification,
        recommended_action: labels.recommended_action,
        rfx_type: labels.rfx_type,
        urgency: labels.urgency,
        // What each read said, so a disagreement can be looked at later.
        written_read: { classification: r.classification, recommended_line_of_business: r.recommended_line_of_business, recommendation_confidence: r.recommendation_confidence },
        jev_read: read,
        citations: groundCitations(body, r.citations, intake_event_id),
        duplicate_candidate_note: r.duplicate_candidate_note,
        rfp_title: r.rfp_title?.trim() || null,
      },
    })
    .run();

  return { status: "ok", row: updated, ai_run_id: run.ai_run_id };
}

const squash = (t: string) => t.toLowerCase().replace(/[\u2018\u2019\u201c\u201d"'`]/g, "").replace(/\s+/g, " ").trim();

/**
 * The read's evidence, checked against this message. The model also sees the other intake
 * subjects (for duplicates) and has cited one of them as this message's evidence (end-to-end
 * run, 2026-09-24): a citation pointing at another intake is dropped. Evidence the text says
 * word for word is `verbatim` and shows as a quote; the model often paraphrases, and that shows
 * as a paraphrase, never inside quote marks. A quote may skip words with an ellipsis; each piece
 * must be there. Wrapping quote marks are removed, since the page adds its own.
 */
export function groundCitations<C extends { evidence_text?: string | null; source_object_id?: string | null }>(body: string, citations: C[], intake_event_id?: string): Array<C & { verbatim?: boolean }> {
  const text = squash(body);
  const said = (quote: string) =>
    quote
      .split(/\.{3}|\u2026/)
      .map((piece) => squash(piece).replace(/^[\s.,;:]+|[\s.,;:]+$/g, ""))
      .filter(Boolean)
      .every((piece) => text.includes(piece));
  return citations
    .filter((c) => !intake_event_id || !c.source_object_id || c.source_object_id === intake_event_id)
    .map((c) => {
      if (!c.evidence_text) return c;
      const evidence_text = c.evidence_text.trim().replace(/^["\u201c\u2018']+|["\u201d\u2019']+$/g, "").trim();
      return { ...c, evidence_text, verbatim: said(evidence_text) };
    });
}

/** The last classification attempt that failed on the provider, per intake event. */
export function classificationFailures(db: Db): Map<string, string> {
  const rows = db
    .select()
    .from(workflow_events)
    .where(eq(workflow_events.event_type, "intake_event.classified"))
    .orderBy(workflow_events.sequence)
    .all();
  // Only the latest attempt counts: a later successful read clears an earlier refusal.
  const out = new Map<string, string>();
  for (const row of rows) {
    if (!row.intake_event_id) continue;
    if (row.reason !== CLASSIFICATION_UNAVAILABLE) {
      out.delete(row.intake_event_id);
      continue;
    }
    const meta = row.metadata as { error?: string };
    out.set(row.intake_event_id, meta.error ?? CLASSIFICATION_UNAVAILABLE);
  }
  return out;
}

// ------------------------------------------------------------ duplicates

export type DuplicateReason = "same_subject" | "same_issuer_within_30_days" | "same_file_checksum";

export interface DuplicateCandidate {
  intake_event_id: string;
  subject_line: string | null;
  received_datetime: string;
  reason: DuplicateReason;
}

/** Lowercase, collapse whitespace, drop reply/forward prefixes and trailing punctuation. */
export function normalizeSubject(subject: string | null | undefined): string {
  return (subject ?? "")
    .toLowerCase()
    .replace(/^\s*((re|fwd|fw)\s*:\s*)+/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function issuerKey(row: Pick<IntakeEventRow, "sender_name" | "source_name">): string {
  return normalizeSubject(row.sender_name ?? row.source_name ?? "");
}

const THIRTY_DAYS_MS = 30 * 86_400_000;

/**
 * Deterministic only — no model. Three ways in: the same normalized subject, the
 * same issuer inside 30 days, or an identical file checksum. A match sets
 * `duplicate_of_intake_event_id` on this event and classifies it
 * `duplicate_candidate`; it never closes anything (BR-001).
 */
export function findDuplicateCandidates(db: Db, intake_event_id: string): DuplicateCandidate[] {
  const found = duplicateCandidates(db, intake_event_id);
  if (found.length > 0) {
    // Point at the earliest match: the original, not another copy.
    const original = [...found].sort((a, b) => a.received_datetime.localeCompare(b.received_datetime))[0];
    db.update(intake_events)
      .set({ duplicate_of_intake_event_id: original.intake_event_id, classification: "duplicate_candidate", human_review_required: true, updated_at: new Date().toISOString() })
      .where(eq(intake_events.intake_event_id, intake_event_id))
      .run();
  }
  return found;
}

/** Read-only: what `findDuplicateCandidates` would flag. Pages render this; only writes call the other. */
export function duplicateCandidates(db: Db, intake_event_id: string): DuplicateCandidate[] {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) throw new Error(`duplicateCandidates: no intake event ${intake_event_id}`);

  const mySubject = normalizeSubject(row.subject_line);
  const myIssuer = issuerKey(row);
  const myChecksums = new Set(intakeDetail(db, intake_event_id).files.map((f) => f.checksum));
  const received = new Date(row.received_datetime).getTime();

  // Only something received earlier can be the original; the first notice is never a duplicate of its own resend.
  const others = db
    .select()
    .from(intake_events)
    .where(ne(intake_events.intake_event_id, intake_event_id))
    .all()
    .filter((o) => o.received_datetime < row.received_datetime);
  const found: DuplicateCandidate[] = [];

  for (const other of others) {
    let reason: DuplicateReason | null = null;
    if (mySubject && normalizeSubject(other.subject_line) === mySubject) {
      reason = "same_subject";
    } else if (myChecksums.size > 0 && intakeDetail(db, other.intake_event_id).files.some((f) => myChecksums.has(f.checksum))) {
      reason = "same_file_checksum";
    } else if (myIssuer && issuerKey(other) === myIssuer) {
      const gap = Math.abs(new Date(other.received_datetime).getTime() - received);
      if (Number.isFinite(gap) && gap <= THIRTY_DAYS_MS) reason = "same_issuer_within_30_days";
    }
    if (reason) found.push({ intake_event_id: other.intake_event_id, subject_line: other.subject_line, received_datetime: other.received_datetime, reason });
  }
  return found;
}

// ---------------------------------------------------------------- review

const STATE_FOR_OUTCOME: Record<(typeof E.INTAKE_REVIEW_OUTCOME)[number], (typeof E.INTAKE_STATE)[number]> = {
  deleted_untracked: "closed_pre_zoho",
  passed_before_zoho: "closed_pre_zoho",
  routed: "routed",
  parked: "parked",
  converted_to_rfp_opportunity: "package_acquisition",
  added_to_rfp: "added_to_rfp",
  pending: "received",
};

/** Outcomes that close the item. BR-001: a close needs a reason, always. */
const CLOSING_OUTCOMES = new Set(["deleted_untracked", "passed_before_zoho"]);

export interface ReviewIntakeInput {
  intake_event_id: string;
  review_outcome: (typeof E.INTAKE_REVIEW_OUTCOME)[number];
  reviewed_by: string;
  reason?: string | null;
  /** Set-aside M17: the person a routed item goes to. The page asks for one; the event keeps it. */
  routed_to?: string | null;
  correlation_id?: string;
}

/**
 * The only writer of `review_outcome`, and so the only path to `convertToRfp`.
 * Guard `close_reason_present`: closing without a reason is refused.
 */
export function reviewIntake(db: Db, input: ReviewIntakeInput): IntakeEventRow {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, input.intake_event_id)).get();
  if (!row) throw new Error(`reviewIntake: no intake event ${input.intake_event_id}`);
  const reason = input.reason?.trim() || null;
  if (CLOSING_OUTCOMES.has(input.review_outcome) && !reason) {
    throw new Error("close_reason_present: closing an intake event needs a reason.");
  }
  const routed_to = input.review_outcome === "routed" ? input.routed_to?.trim() || null : null;
  if (routed_to && !db.select({ id: people.person_id }).from(people).where(eq(people.person_id, routed_to)).get()) {
    throw new Error(`reviewIntake: no person ${routed_to}`);
  }
  const reviewed_at = new Date().toISOString();

  const updated = db
    .update(intake_events)
    .set({
      review_outcome: input.review_outcome,
      reviewed_by: input.reviewed_by,
      reviewed_at,
      // Conversion and adding to an RFP set the state themselves, once the files have moved.
      state: input.review_outcome === "converted_to_rfp_opportunity" || input.review_outcome === "added_to_rfp" ? row.state : STATE_FOR_OUTCOME[input.review_outcome],
      updated_at: reviewed_at,
    })
    .where(eq(intake_events.intake_event_id, input.intake_event_id))
    .returning()
    .get();

  db.insert(workflow_events)
    .values({
      correlation_id: input.correlation_id ?? `intake-${input.intake_event_id}`,
      intake_event_id: input.intake_event_id,
      event_type: "intake_event.reviewed",
      previous_state: row.state,
      new_state: updated.state,
      actor_type: "user",
      actor_id: input.reviewed_by,
      reason,
      related_object_type: "intake_event",
      related_object_id: input.intake_event_id,
      metadata: {
        review_outcome: input.review_outcome,
        system_classification: row.classification,
        system_recommended_action: row.recommended_action,
        ...(routed_to ? { routed_to } : {}),
      },
    })
    .run();

  return updated;
}

/**
 * Set-aside M17: who each routed item went to, by intake id, read from its latest review.
 * An item routed before the page asked for a person has no entry.
 */
export function routedOwners(db: Db, intake_event_ids?: string[]): Map<string, { person_id: string; name: string }> {
  const events = db
    .select({ intake_event_id: workflow_events.intake_event_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(
      intake_event_ids
        ? and(eq(workflow_events.event_type, "intake_event.reviewed"), inArray(workflow_events.intake_event_id, intake_event_ids.length ? intake_event_ids : [""]))
        : eq(workflow_events.event_type, "intake_event.reviewed"),
    )
    .orderBy(asc(workflow_events.sequence))
    .all();
  const latest = new Map<string, string | null>();
  for (const e of events) {
    if (!e.intake_event_id) continue;
    const m = e.metadata as { review_outcome?: string; routed_to?: string } | null;
    latest.set(e.intake_event_id, m?.review_outcome === "routed" ? (m.routed_to ?? null) : null);
  }
  const ids = [...new Set([...latest.values()].filter((x): x is string => !!x))];
  const names = new Map(ids.length ? db.select({ id: people.person_id, name: people.name }).from(people).where(inArray(people.person_id, ids)).all().map((p) => [p.id, p.name] as const) : []);
  const out = new Map<string, { person_id: string; name: string }>();
  for (const [intake, person] of latest) if (person && names.has(person)) out.set(intake, { person_id: person, name: names.get(person)! });
  return out;
}

/** Set-aside M15: the RFP type the latest read of an intake item settled on, if it settled on one. */
export function intakeRfxType(db: Db, intake_event_id: string): E.RfxType | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.classified")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const t = (ev?.metadata as { rfx_type?: string | null } | undefined)?.rfx_type;
  return t && (E.RFX_TYPE as readonly string[]).includes(t) ? (t as E.RfxType) : null;
}

// --------------------------------------------------------------- convert

export interface ConvertToRfpInput {
  intake_event_id: string;
  converted_by: string;
  rfp_name: string;
  issuer_name: string;
  line_of_business: (typeof E.LINE_OF_BUSINESS)[number];
  /** D-041. The CRM's Entity; derived from the line when not given. */
  entity?: (typeof E.ENTITY)[number];
  /** Set-aside M15. The CRM's RFP Type; the intake read's when not given. */
  rfx_type?: E.RfxType | null;
  solicitation_number?: string | null;
  /** AI plan 3.5: the due day the person kept from intake's read, "2026-10-14", stored as the end of that day on TSI's clock until extraction reads the exact time. */
  submission_deadline?: string | null;
  correlation_id?: string;
}

export interface ConvertToRfpResult {
  rfp_id: string;
  package_item_ids: string[];
}

/**
 * Creates the RFP record, moves the staged files into the package store, and
 * writes both `intake_event.converted` and `rfp.created`. Refuses unless
 * `reviewIntake` has already recorded the conversion outcome — no automatic
 * conversion, ever.
 */
export async function convertToRfp(db: Db, input: ConvertToRfpInput): Promise<ConvertToRfpResult> {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, input.intake_event_id)).get();
  if (!row) throw new Error(`convertToRfp: no intake event ${input.intake_event_id}`);
  if (row.review_outcome !== "converted_to_rfp_opportunity") {
    throw new Error("convertToRfp: record the review outcome through reviewIntake first.");
  }
  if (row.converted_rfp_id) {
    const existing = db.select({ id: sql<string>`1` }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, row.converted_rfp_id)).get();
    if (existing) return { rfp_id: row.converted_rfp_id, package_item_ids: [] };
  }

  const correlation_id = input.correlation_id ?? `intake-${input.intake_event_id}`;
  const rfp = db
    .insert(rfp_opportunities)
    .values({
      intake_event_id: input.intake_event_id,
      rfp_name: input.rfp_name,
      issuer_name: input.issuer_name,
      line_of_business: input.line_of_business,
      entity: input.entity ?? entityForLine(input.line_of_business),
      solicitation_number: input.solicitation_number ?? null,
      rfx_type: input.rfx_type === undefined ? intakeRfxType(db, input.intake_event_id) : input.rfx_type,
      submission_deadline: endOfDayOrNull(input.submission_deadline),
      next_action: "Acquire the package",
    })
    .returning()
    .get();

  const staged = intakeDetail(db, input.intake_event_id).files;
  const files: AddPackageItemFile[] = staged
    .filter((f) => fs.existsSync(f.path))
    .map((f) => ({ path: f.path, original_filename: f.original_filename, source_type: f.source_type, captured_by: input.converted_by }));
  const items = files.length > 0 ? await addPackageItems(db, rfp.rfp_id, files, { correlation_id }) : [];
  // The package's text is what inventory and extraction read; adding files on Package reads it the same way.
  for (const item of items) {
    if (!READABLE.test(item.original_filename ?? item.normalized_display_name)) continue;
    try {
      await extractText(db, item.package_item_id, { correlation_id, actor_type: "system" });
    } catch {
      // A file that can't be read stays listed with no text, as on Package.
    }
  }

  const now = new Date().toISOString();
  db.update(intake_events)
    .set({ state: "converted_to_rfp", converted_rfp_id: rfp.rfp_id, updated_at: now })
    .where(eq(intake_events.intake_event_id, input.intake_event_id))
    .run();

  db.insert(workflow_events)
    .values({
      correlation_id,
      intake_event_id: input.intake_event_id,
      rfp_id: rfp.rfp_id,
      event_type: "intake_event.converted",
      previous_state: row.state,
      new_state: "converted_to_rfp",
      actor_type: "user",
      actor_id: input.converted_by,
      reason: `Converted to ${input.rfp_name}.`,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { package_item_count: items.length },
    })
    .run();

  db.insert(workflow_events)
    .values({
      correlation_id,
      rfp_id: rfp.rfp_id,
      intake_event_id: input.intake_event_id,
      event_type: "rfp.created",
      new_state: "package_acquisition",
      actor_type: "user",
      actor_id: input.converted_by,
      reason: "Created from an intake event.",
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { intake_event_id: input.intake_event_id },
    })
    .run();

  return { rfp_id: rfp.rfp_id, package_item_ids: items.map((i) => i.package_item_id) };
}

// ------------------------------------------------------- command centre

export interface RfpSignalCounts {
  open_gate_count: number;
  at_risk_milestone_count: number;
  awaiting_sme_count: number;
}

/** Counts the command-center row needs, by rfp_id, in three grouped queries. */
export function rfpSignalCounts(db: Db): Map<string, RfpSignalCounts> {
  const out = new Map<string, RfpSignalCounts>();
  const at = (id: string) => {
    const existing = out.get(id);
    if (existing) return existing;
    const fresh = { open_gate_count: 0, at_risk_milestone_count: 0, awaiting_sme_count: 0 };
    out.set(id, fresh);
    return fresh;
  };

  for (const r of db.all<{ rfp_id: string; n: number }>(
    // Audit A5-02: after a pursue, an undecided gate is a condition on the Submit checklist, not an open gate.
    sql`select g.rfp_id as rfp_id, count(*) as n from requirement_gates g where g.final_disposition = 'unresolved' and ${gateRfpNotPursued} group by g.rfp_id`,
  )) {
    at(r.rfp_id).open_gate_count = Number(r.n);
  }
  for (const r of db.all<{ rfp_id: string; n: number }>(
    sql`select rfp_id, count(*) as n from project_milestones where status in ('at_risk', 'missed') group by rfp_id`,
  )) {
    at(r.rfp_id).at_risk_milestone_count = Number(r.n);
  }
  for (const r of db.all<{ rfp_id: string; n: number }>(
    sql`select rfp_id, count(*) as n from sme_questions where status = 'awaiting_response' group by rfp_id`,
  )) {
    at(r.rfp_id).awaiting_sme_count = Number(r.n);
  }
  return out;
}

/** Guard used by the intake queue: an event already converted must not convert twice. */
export function convertedRfpName(db: Db, converted_rfp_id: string | null): string | null {
  if (!converted_rfp_id) return null;
  return db.select({ n: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, converted_rfp_id)).get()?.n ?? null;
}
