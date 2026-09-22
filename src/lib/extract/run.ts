import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { extractMetadata, type ExtractMetadataResult } from "./metadata";
import { decomposeRequirements, type DecomposeResult } from "./requirements";
import { assessGates, type AssessGatesResult } from "./gates";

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
  cost_usd: number;
}

const RUNNABLE_STATES = ["package_ready", "analysis_in_progress"];

export interface RunExtractionOptions {
  /** Caps the untrusted context. The self-check uses it to keep an OpenAI pass small. */
  maxChars?: number;
}

export async function runExtraction(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  opts: RunExtractionOptions = {},
): Promise<RunExtractionResult> {
  const job = db
    .insert(jobs)
    .values({ kind: "extraction", rfp_id, correlation_id, status: "running", progress: 0, progress_message: "Reading the package", started_at: new Date().toISOString() })
    .returning()
    .get();

  const finish = (patch: { status: "succeeded" | "failed"; progress: number; progress_message: string; result?: unknown; error?: string }) => {
    db.update(jobs).set({ ...patch, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  };

  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) {
    finish({ status: "failed", progress: 0, progress_message: "No such RFP", error: "No such RFP" });
    return { ok: false, job_id: job.job_id, reason: "No such RFP.", cost_usd: 0 };
  }
  if (!RUNNABLE_STATES.includes(rfp.lifecycle_state)) {
    const reason = `Extraction runs from package ready. This RFP is ${rfp.lifecycle_state.replace(/_/g, " ")}.`;
    finish({ status: "failed", progress: 0, progress_message: reason, error: reason });
    return { ok: false, job_id: job.job_id, reason, cost_usd: 0 };
  }

  try {
    const metadata = await extractMetadata(db, gateway, rfp_id, correlation_id, { maxChars: opts.maxChars });
    if (metadata.status === "skipped") {
      finish({ status: "failed", progress: 0, progress_message: metadata.reason ?? "Skipped", error: metadata.reason });
      return { ok: false, job_id: job.job_id, reason: metadata.reason, metadata, cost_usd: 0 };
    }
    db.update(jobs)
      .set({ progress: 0.33, progress_message: `${metadata.fields_written} fields read. Decomposing requirements` })
      .where(eq(jobs.job_id, job.job_id))
      .run();

    const requirementsResult = await decomposeRequirements(db, gateway, rfp_id, correlation_id, opts.maxChars ? { maxChars: opts.maxChars } : {});
    db.update(jobs)
      .set({ progress: 0.75, progress_message: `${requirementsResult.requirements_written} requirements. Assessing gates` })
      .where(eq(jobs.job_id, job.job_id))
      .run();

    const gates = await assessGates(db, gateway, rfp_id, correlation_id);

    if (rfp.lifecycle_state === "package_ready") {
      const now = new Date().toISOString();
      db.update(rfp_opportunities)
        .set({ lifecycle_state: "analysis_in_progress", updated_at: now })
        .where(eq(rfp_opportunities.rfp_id, rfp_id))
        .run();
      db.insert(workflow_events)
        .values({
          correlation_id,
          rfp_id,
          event_type: "rfp.state_changed",
          actor_type: "system",
          actor_id: "extract.runExtraction",
          previous_state: "package_ready",
          new_state: "analysis_in_progress",
          reason: "Extraction started",
          metadata: {},
        })
        .run();
    }

    const cost_usd = (metadata.cost_usd ?? 0) + requirementsResult.cost_usd + (gates.cost_usd ?? 0);
    const result = {
      fields: metadata.fields_written,
      conflicting: metadata.conflicting,
      requirements: requirementsResult.requirements_written,
      gates: gates.gates_written,
      cost_usd,
    };
    finish({ status: "succeeded", progress: 1, progress_message: `${result.requirements} requirements, ${result.gates} gates`, result });
    return { ok: true, job_id: job.job_id, metadata, requirements: requirementsResult, gates, cost_usd };
  } catch (err) {
    const message = (err as Error).message;
    finish({ status: "failed", progress: 0, progress_message: "Extraction failed", error: message });
    return { ok: false, job_id: job.job_id, reason: message, cost_usd: 0 };
  }
}

/** Latest extraction job for the RFP, for the page's progress line. */
export function latestExtractionJob(db: Db, rfp_id: string) {
  return db
    .select()
    .from(jobs)
    .where(eq(jobs.rfp_id, rfp_id))
    .all()
    .filter((j) => j.kind === "extraction")
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
}
