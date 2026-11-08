import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_chunks, extracted_fields, jobs, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { isClosed, isLive } from "@/lib/rfp/lifecycle";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { extractMetadata, type ExtractMetadataResult } from "./metadata";
import { decomposeRequirements, type DecomposeResult } from "./requirements";
import { assessGates, type AssessGatesResult } from "./gates";
import { sortRequiredForms, unsortedForms, type SortResult } from "./required-forms";
import { readPlaces } from "./destinations";
import { failJobIfOpen, startJob } from "./jobs";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { MoveRefused, transition } from "@/lib/decide/context";
import { scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { count } from "@/lib/format/count";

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

const RUNNABLE_STATES = ["package_ready", "analysis_in_progress"];

export interface RunExtractionOptions {
  /** Caps the untrusted context. The self-check uses it to keep an OpenAI pass small. */
  maxChars?: number;
  /** A job row the caller already opened (the detached start). Otherwise one is opened here. */
  job_id?: string;
}

/** Whether any package file has text stored: what extraction reads. */
export function hasReadFiles(db: Db, rfp_id: string): boolean {
  return !!db.select({ id: document_chunks.chunk_id }).from(document_chunks).where(eq(document_chunks.rfp_id, rfp_id)).limit(1).get();
}

/** Why extraction cannot run for this RFP, or null when it can. The page asks before it starts a job. */
export function extractionRefusal(db: Db, rfp_id: string): string | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  // Scanned pages not read yet: the words would be read from the passages as they stand (parsing step 4).
  const scanning = scanReadWaiting(db, rfp_id);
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
  const run = (kind: string, status?: "succeeded") =>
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
    !!db.select({ id: jobs.job_id }).from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, "extraction"), eq(jobs.status, "succeeded"))).limit(1).get() ||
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
  try {
    transition(db, {
      move: "package_ready",
      rfp_id,
      from: "package_acquisition",
      to: "package_ready",
      correlation_id,
      actor_id,
      actor_type: "system",
      reason: "The package files are in and read",
      patch: { next_action: "Read the package" },
    });
  } catch (e) {
    // D-437: someone moved it meanwhile, so the package read leaves the stage where it is.
    if (e instanceof MoveRefused) return false;
    throw e;
  }
  return true;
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

export async function runExtraction(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  opts: RunExtractionOptions = {},
): Promise<RunExtractionResult> {
  const job_id = opts.job_id ?? startJob(db, { kind: "extraction", rfp_id, correlation_id, progress_message: "Reading the package" }).job_id;
  const job = { job_id };

  const finish = (patch: { status: "succeeded" | "failed"; progress: number; progress_message: string; result?: unknown; error?: string }) => {
    db.update(jobs).set({ ...patch, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  };

  // Fields, then requirements, save as they are read: a failure after the fields keeps what came before.
  let kept = false;
  try {
    const refusal = extractionRefusal(db, rfp_id);
    if (!refusal) markPackageReady(db, rfp_id, correlation_id, "extract.runExtraction");
    if (refusal) {
      finish({ status: "failed", progress: 0, progress_message: refusal, error: refusal });
      return { ok: false, job_id: job.job_id, reason: refusal, cost_usd: 0 };
    }
    // The stage before the reads, after markPackageReady: the only thing the move after them compares against.
    const startedAt = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.s;

    const metadata = await extractMetadata(db, gateway, rfp_id, correlation_id, { maxChars: opts.maxChars });
    if (metadata.status === "skipped") {
      finish({ status: "failed", progress: 0, progress_message: metadata.reason ?? "Skipped", error: metadata.reason });
      return { ok: false, job_id: job.job_id, reason: metadata.reason, metadata, cost_usd: 0 };
    }
    kept = true;
    db.update(jobs)
      .set({ progress: 0.33, progress_message: `${metadata.fields_written} fields read. Decomposing requirements` })
      .where(eq(jobs.job_id, job.job_id))
      .run();

    const requirementsResult = await decomposeRequirements(db, gateway, rfp_id, correlation_id, opts.maxChars ? { maxChars: opts.maxChars } : {});
    db.update(jobs)
      .set({ progress: 0.75, progress_message: `${requirementsResult.requirements_written} requirements. Assessing gates` })
      .where(eq(jobs.job_id, job.job_id))
      .run();

    // D-150: sort the forms it found. Never throws; a failed read leaves them "Not sorted yet".
    const forms = unsortedForms(db, rfp_id).length ? await sortRequiredForms(db, gateway, rfp_id, correlation_id) : undefined;
    // D-248: where the RFP's instructions say answers go. Never throws; a failed read leaves the app's own suggestions.
    await readPlaces(db, gateway, rfp_id, correlation_id);

    const gates = await assessGates(db, gateway, rfp_id, correlation_id);

    // D-437: the move compares against package_ready, the stage this job set or found before the reads, never
    // the row read then. An RFP moved while the model read (closed, decided, anything) stays where it is, and the
    // job still succeeds with what it read.
    if (startedAt === "package_ready") {
      try {
        transition(db, {
          move: "analysis",
          rfp_id,
          from: "package_ready",
          to: "analysis_in_progress",
          correlation_id,
          actor_id: "extract.runExtraction",
          actor_type: "system",
          reason: "Extraction started",
        });
      } catch (e) {
        if (!(e instanceof MoveRefused)) throw e;
      }
    }

    const cost_usd = (metadata.cost_usd ?? 0) + requirementsResult.cost_usd + (gates.cost_usd ?? 0);
    const result = {
      fields: metadata.fields_written,
      conflicting: metadata.conflicting,
      requirements: requirementsResult.requirements_written,
      gates: gates.gates_written,
      cost_usd,
    };
    finish({ status: "succeeded", progress: 1, progress_message: `${result.requirements} requirements, ${result.gates} gates${readNote(requirementsResult)}${forms?.status === "failed" ? "; the required forms were not sorted" : ""}`, result });
    return { ok: true, job_id: job.job_id, metadata, requirements: requirementsResult, gates, forms, cost_usd };
  } catch (err) {
    const plain = plainError(err);
    const message = kept ? `${plain.split(/,? (?:so|and) nothing was saved/)[0]}. What was read before it stopped is kept; run extraction again to finish.` : plain;
    finish({ status: "failed", progress: 0, progress_message: "Extraction failed", error: message });
    return { ok: false, job_id: job.job_id, reason: message, cost_usd: 0 };
  } finally {
    failJobIfOpen(db, job.job_id, "Extraction stopped without finishing.");
  }
}
