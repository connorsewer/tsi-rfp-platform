import { and, inArray, lt } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { jobs } from "@/lib/domain/schema";
import { STEP_KINDS, readyToStart, startStep, type StepKind } from "@/lib/chain/steps";
import { draftAll } from "@/lib/draft/batch";
import { draftingRefusal } from "@/lib/draft/draft";
import { runDetached, startJob, type JobRow } from "./jobs";

/**
 * AI plan phase 2: runs survive a restart. Every deploy restarts the site, and a run in
 * progress dies with the process. Until now its row read as running for 15 minutes (so Draft
 * all stayed blocked) and then as failed, and someone had to start it again. At start-up the
 * site now closes every run the old process left open, and picks the interrupted ones back up:
 * a drafting run drafts what it had left (never more than it planned, never an answered
 * question), and a chain step starts again when its result still isn't there. Anything else is
 * closed with a sentence saying to run it again. The old 15-minute expiry stays as the fallback.
 */

export const RESTARTED = "The site restarted while this ran.";

export interface Recovery {
  closed: number;
  resumed: Array<{ kind: string; rfp_id: string | null; job_id: string }>;
}

const isStep = (kind: string): kind is StepKind => (STEP_KINDS as readonly string[]).includes(kind);

export function interruptedJobs(db: Db, bootAt: Date): JobRow[] {
  return db
    .select()
    .from(jobs)
    .where(and(inArray(jobs.status, ["running", "queued"]), lt(jobs.created_at, bootAt.toISOString())))
    .all();
}

/** How many drafts an interrupted run still had to do, from its plan and its progress. */
export function draftsLeft(job: JobRow): number {
  const queued = Number((job.payload as { queued?: number }).queued ?? 0);
  return Math.max(0, queued - Math.round(job.progress * queued));
}

export function recoverJobs(db: Db, gateway: AiGateway, bootAt: Date = new Date()): Recovery {
  const out: Recovery = { closed: 0, resumed: [] };
  for (const job of interruptedJobs(db, bootAt)) {
    let resumed: string | null = null;
    try {
      if (job.kind === "drafting" && job.rfp_id && !draftingRefusal(db, job.rfp_id)) {
        const left = draftsLeft(job);
        if (left > 0) {
          const payload = job.payload as { only?: string[] } & Record<string, unknown>;
          const correlation_id = `${job.correlation_id}-resumed`;
          const next = startJob(db, { kind: "drafting", rfp_id: job.rfp_id, correlation_id, progress_message: `Picking up after a restart: ${left} to draft` });
          const only = Array.isArray(payload.only) ? new Set(payload.only) : undefined;
          runDetached(db, next.job_id, () => draftAll(db, gateway, job.rfp_id!, correlation_id, { job_id: next.job_id, limit: left, only, payload: { ...payload, resumed_from: job.job_id } }));
          resumed = next.job_id;
        }
      } else if (job.rfp_id && isStep(job.kind)) {
        // Close first, so the step isn't refused as already running.
        close(db, job, false);
        if (readyToStart(db, job.rfp_id, job.kind)) {
          const r = startStep(db, gateway, job.rfp_id, job.kind, { after: "restart" });
          if (r.ok) resumed = r.job_id;
        }
      }
    } catch (err) {
      console.error("[recover]", job.job_id, err);
    }
    close(db, job, !!resumed);
    out.closed++;
    if (resumed) out.resumed.push({ kind: job.kind, rfp_id: job.rfp_id, job_id: resumed });
  }
  return out;
}

function close(db: Db, job: JobRow, resumed: boolean) {
  const message = `${RESTARTED} ${resumed ? "It started again on its own." : "Run it again."}`;
  db.update(jobs)
    .set({ status: "failed", error: message, progress_message: message, finished_at: new Date().toISOString() })
    .where(and(inArray(jobs.status, ["running", "queued"]), inArray(jobs.job_id, [job.job_id])))
    .run();
}
