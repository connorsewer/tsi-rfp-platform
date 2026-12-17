import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_chunks, extracted_fields, jobs, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { isClosed, isLive, span } from "@/lib/rfp/lifecycle";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { applyReadingRules } from "./reading-rules";
import { extractMetadata, type ExtractMetadataResult } from "./metadata";
import { decomposeRequirements, type DecomposeResult } from "./requirements";
import { assessGates, type AssessGatesResult } from "./gates";
import { sortRequiredForms, unsortedForms, type SortResult } from "./required-forms";
import { readPlaces } from "./destinations";
import { startOutlineRead, writeOutlineRead } from "./outline-step";
import { startRowsJob, vouch } from "@/lib/chain/queue";
import { failJobIfOpen } from "./jobs";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { recordEvent } from "@/lib/domain/events";
import { scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { count, countGrouped, groupedNumber } from "@/lib/format/count";
import { requirementCount } from "./outline";
import type { StepKind } from "@/lib/chain/steps";
import { holdingRows, RowsLeaseLost } from "@/lib/chain/rows-lease";

/**
 * WO-extract item 6. metadata -> requirements -> gates, with a `jobs` row the
 * extraction page polls. `package_ready -> analysis_in_progress` happens once,
 * on the first run; a re-run from `analysis_in_progress` changes no state.
 */

export interface RunExtractionResult {
  ok: boolean;
  job_id: string;
  reason?: string;
  metadata?: ExtractMetadataResult;
  requirements?: DecomposeResult;
  gates?: AssessGatesResult;
  /** D-150: the required forms read, when any were unsorted. Its failure never fails extraction. */
  forms?: SortResult;
  cost_usd: number;
}

const RUNNABLE_STATES = span("package_ready", "analysis_in_progress");

export interface RunExtractionOptions {
  /** Caps the untrusted context. The self-check uses it to keep an OpenAI pass small. */
  maxChars?: number;
  /** A job row the caller already opened (the detached start). Otherwise one is opened here. */
  job_id?: string;
  /** D-545: read now, without waiting for scanned pages still being read; their rows are read when they finish. */
  anyway?: boolean;
}

/** Whether any package file has text stored: what extraction reads. */
export function hasReadFiles(db: Db, rfp_id: string): boolean {
  return !!db.select({ id: document_chunks.chunk_id }).from(document_chunks).where(eq(document_chunks.rfp_id, rfp_id)).limit(1).get();
}

/** Why extraction cannot run for this RFP, or null when it can. The page asks before it starts a job. */
export function extractionRefusal(db: Db, rfp_id: string, opts: { anyway?: boolean } = {}): string | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  // Scanned pages not read yet: the words would be read from the passages as they stand (parsing step 4).
  // D-545: a person can read now anyway; the scanned pages' rows are read when they finish (readScansThatWaited).
  const scanning = opts.anyway ? null : scanReadWaiting(db, rfp_id);
  if (scanning) return scanning;
  if (RUNNABLE_STATES.includes(rfp.lifecycle_state)) return null;
  // D-151: the package is read as soon as its files are in; no attestation first.
  if (rfp.lifecycle_state === "package_acquisition") return hasReadFiles(db, rfp_id) ? null : "Extraction starts once the package files are in and read.";
  if (isClosed(rfp.lifecycle_state)) return "This RFP is closed.";
  // A CRM record lands at the stage the CRM shows (Triage is decision_pending) with no files, so it
  // never passed through extraction. Once files are added there, it reads them the first time.
  if (isLive(rfp.lifecycle_state) && !extractionRan(db, rfp_id)) return hasReadFiles(db, rfp_id) ? null : "Extraction starts once the package files are in and read.";
  return "Extraction already ran for this RFP.";
}

/**
 * A first read that stopped part way (the site restarted, the AI failed) and nothing has read the whole
 * package since (Read this file reads one file, so it doesn't count). The rows it left don't make it a finished read: running it again finishes the read, and a
 * run adds no row twice.
 */
export function extractionUnfinished(db: Db, rfp_id: string): boolean {
  const run = (kind: StepKind, status?: "succeeded") =>
    !!db
      .select({ id: jobs.job_id })
      .from(jobs)
      .where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, kind), status ? eq(jobs.status, status) : undefined, kind === "reread" ? sql`json_extract(${jobs.payload}, '$.package_item_id') is null` : undefined))
      .limit(1)
      .get();
  return run("extraction") && !run("extraction", "succeeded") && !run("reread", "succeeded");
}

/** Whether this RFP's package was ever read: a finished run, or fields or requirements it left, unless that run stopped part way. */
function extractionRan(db: Db, rfp_id: string): boolean {
  if (extractionUnfinished(db, rfp_id)) return false;
  return (
    !!db.select({ id: jobs.job_id }).from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, "extraction" satisfies StepKind), eq(jobs.status, "succeeded"))).limit(1).get() ||
    !!db.select({ id: extracted_fields.extracted_field_id }).from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).limit(1).get() ||
    !!db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get()
  );
}

/**
 * D-151. The package is ready once its files are in and read: package_acquisition -> package_ready,
 * from the inventory that follows Intake's convert or Add files (or a person's Run extraction).
 * Returns whether it moved.
 */
export function markPackageReady(db: Db, rfp_id: string, correlation_id: string, actor_id: string): boolean {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (rfp?.s !== "package_acquisition" || !hasReadFiles(db, rfp_id)) return false;
  db.update(rfp_opportunities).set({ lifecycle_state: "package_ready", updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "rfp.state_changed",
    actor_id,
    previous_state: "package_acquisition",
    new_state: "package_ready",
    reason: "The package files are in and read",
    metadata: {},
  });
  return true;
}

/** The job line while the requirements are read, first or again: how many parts of the package are done. */
export function requirementsLine(done: number, total: number, again = false): string {
  return `Reading the requirements${again ? " again" : ""}, part ${Math.min(done, total)} of ${total}`;
}

/** Whether a file of this RFP had its text stored after `at`: one the fields read that started then did not see. */
export function filesAddedSince(db: Db, rfp_id: string, at: string): boolean {
  return !!db
    .select({ id: package_items.package_item_id })
    .from(package_items)
    .where(and(eq(package_items.rfp_id, rfp_id), gt(package_items.text_extracted_at, at)))
    .limit(1)
    .get();
}

/**
 * Parsing step 2: what the job line adds when the requirements read isn't whole. A passage no read gave
 * a kind is never dropped quietly, and a row the two reads disagree on waits for a person.
 */
export function readNote(r: Pick<DecomposeResult, "status" | "files" | "disagreements">): string {
  if (r.status !== "ok") return "";
  const unread = r.files.reduce((n, f) => n + f.unaccounted, 0);
  const once = r.files.reduce((n, f) => n + f.read_once, 0);
  const notes = [
    unread ? `${count(unread, "passage")} not read yet; read again to finish` : "",
    once ? `${count(once, "row")} the second read did not reach; read again to check` : "",
    r.files.some((f) => !f.unaccounted && !f.read_once && !f.complete) ? "a file was not read whole; Requirements says which" : "",
    r.disagreements ? `${count(r.disagreements, "row")} the two reads disagree on, to confirm` : "",
  ].filter(Boolean);
  return notes.length ? `; ${notes.join("; ")}` : "";
}

/**
 * The job line when the read finishes. The count is the list's own (Requirements and get_rfp: no headings, no removed
 * rows). A read that finishes one a restart or a failure stopped finds that one's rows already on the list and writes
 * only the rest, so those are said apart (the 12-17 MTA read said 8157 while the list held 10798).
 */
export function finishedLine(r: { on_list: number; new_rows: number; gates: number; note: string; forms_failed: boolean }): string {
  const earlier = r.on_list - r.new_rows;
  const kept = earlier > 0 ? ` (${groupedNumber(r.new_rows)} new; ${groupedNumber(earlier)} kept from a read that stopped before)` : "";
  return `${countGrouped(r.on_list, "requirement")}${kept}, ${count(r.gates, "gate")}${r.note}${r.forms_failed ? "; the required forms were not sorted" : ""}`;
}

export async function runExtraction(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  opts: RunExtractionOptions = {},
): Promise<RunExtractionResult> {
  if (opts.job_id) return extractInto(db, gateway, rfp_id, correlation_id, opts, opts.job_id, false);
  // D-604: a run opened here (a script) holds the rows through its own row, as a queued run does, or gets no row at all.
  let row: { job_id: string; claimed_at: string | null };
  try {
    row = startRowsJob(db, { kind: "extraction" satisfies StepKind, rfp_id, correlation_id, progress_message: "Reading the package" });
  } catch (err) {
    return { ok: false, job_id: "", reason: err instanceof Error ? err.message : String(err), cost_usd: 0 };
  }
  return holdingRows({ job_id: row.job_id, claimed_at: row.claimed_at! }, () => extractInto(db, gateway, rfp_id, correlation_id, opts, row.job_id, true));
}

async function extractInto(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string, opts: RunExtractionOptions, job_id: string, inline: boolean): Promise<RunExtractionResult> {
  const job = { job_id };
  let stopVouching: (() => void) | null = null;

  const finish = (patch: { status: "succeeded" | "failed"; progress: number; progress_message: string; result?: unknown; error?: string }) => {
    db.update(jobs).set({ ...patch, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  };

  // Fields, then requirements, save as they are read: a failure after the fields keeps what came before.
  let kept = false;
  let lost = false;
  try {
    // A row opened here runs inline, so this call vouches for it; a handed-in row has its worker.
    if (inline) stopVouching = vouch(db, job_id);
    const refusal = extractionRefusal(db, rfp_id, { anyway: opts.anyway });
    if (!refusal) markPackageReady(db, rfp_id, correlation_id, "extract.runExtraction");
    if (refusal) {
      finish({ status: "failed", progress: 0, progress_message: refusal, error: refusal });
      return { ok: false, job_id: job.job_id, reason: refusal, cost_usd: 0 };
    }
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;

    const fieldsReadFrom = new Date().toISOString();
    let metadata = await extractMetadata(db, gateway, rfp_id, correlation_id, { maxChars: opts.maxChars });
    if (metadata.status === "skipped") {
      finish({ status: "failed", progress: 0, progress_message: metadata.reason ?? "Skipped", error: metadata.reason });
      return { ok: false, job_id: job.job_id, reason: metadata.reason, metadata, cost_usd: 0 };
    }
    kept = true;
    // D-567: the response outline is read from the passages while the other reads run. Never rejects.
    const outlineRead = startOutlineRead(db, gateway, rfp_id, correlation_id);
    const fields = metadata.fields_written;
    const say = (progress: number, progress_message: string) => db.update(jobs).set({ progress, progress_message }).where(eq(jobs.job_id, job.job_id)).run();
    say(0.33, `${fields} fields read. Reading the requirements`);

    // D-518. The longest step: a large RFP is many parts read one after another, so the line counts them.
    const requirementsResult = await decomposeRequirements(db, gateway, rfp_id, correlation_id, {
      ...(opts.maxChars ? { maxChars: opts.maxChars } : {}),
      onProgress: (done, total) => say(0.33 + 0.4 * (done / total), `${fields} fields read. ${requirementsLine(done, total)}`),
    });

    // A file added after the fields were read had its questions read above; its fields are read now too.
    // A read again keeps every field a person confirmed (extractMetadata).
    let fieldsCost = metadata.cost_usd ?? 0;
    if (filesAddedSince(db, rfp_id, fieldsReadFrom)) {
      say(0.73, "Reading the fields of the files added while this ran");
      const again = await extractMetadata(db, gateway, rfp_id, correlation_id, { maxChars: opts.maxChars });
      fieldsCost += again.cost_usd ?? 0;
      if (again.status !== "skipped") metadata = again;
    }
    db.update(jobs)
      .set({ progress: 0.75, progress_message: `${requirementsResult.requirements_written} requirements. Assessing gates` })
      .where(eq(jobs.job_id, job.job_id))
      .run();

    // D-150: sort the forms it found. Never throws; a failed read leaves them "Not sorted yet".
    const forms = unsortedForms(db, rfp_id).length ? await sortRequiredForms(db, gateway, rfp_id, correlation_id) : undefined;
    // D-248: where the RFP's instructions say answers go. Never throws; a failed read leaves the app's own suggestions.
    await readPlaces(db, gateway, rfp_id, correlation_id);

    const gates = await assessGates(db, gateway, rfp_id, correlation_id);
    // R1 and R2a, once gates are read (a gated row stays). No model call.
    applyReadingRules(db, { rfp_id, correlation_id });
    // Once the rows are settled, Signet's outline proposal is written, with one Undo. Never throws.
    writeOutlineRead(db, rfp_id, correlation_id, await outlineRead);

    if (rfp.lifecycle_state === "package_ready") {
      const now = new Date().toISOString();
      db.update(rfp_opportunities)
        .set({ lifecycle_state: "analysis_in_progress", updated_at: now })
        .where(eq(rfp_opportunities.rfp_id, rfp_id))
        .run();
      recordEvent(db, {
        correlation_id,
        rfp_id,
        event_type: "rfp.state_changed",
        actor_type: "system",
        actor_id: "extract.runExtraction",
        previous_state: "package_ready",
        new_state: "analysis_in_progress",
        reason: "Extraction started",
        metadata: {},
      });
    }

    const cost_usd = fieldsCost + requirementsResult.cost_usd + (gates.cost_usd ?? 0);
    const result = {
      fields: metadata.fields_written,
      conflicting: metadata.conflicting,
      requirements: requirementsResult.requirements_written,
      gates: gates.gates_written,
      cost_usd,
    };
    const progress_message = finishedLine({ on_list: requirementCount(db, rfp_id), new_rows: result.requirements - (requirementsResult.by_kind.heading ?? 0), gates: result.gates, note: readNote(requirementsResult), forms_failed: forms?.status === "failed" });
    finish({ status: "succeeded", progress: 1, progress_message, result });
    return { ok: true, job_id: job.job_id, metadata, requirements: requirementsResult, gates, forms, cost_usd };
  } catch (err) {
    if (err instanceof RowsLeaseLost) {
      lost = true;
      throw err;
    }
    const plain = plainError(err);
    const message = kept ? `${plain.split(/,? (?:so|and) nothing was saved/)[0]}. What was read before it stopped is kept; run extraction again to finish.` : plain;
    finish({ status: "failed", progress: 0, progress_message: "Extraction failed", error: message });
    return { ok: false, job_id: job.job_id, reason: message, cost_usd: 0 };
  } finally {
    stopVouching?.();
    if (!lost) failJobIfOpen(db, job.job_id, "Extraction stopped without finishing.");
  }
}
