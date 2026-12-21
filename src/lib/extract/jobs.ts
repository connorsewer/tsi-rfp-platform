import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs } from "@/lib/domain/schema";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { track } from "@/lib/chain/queue";

/**
 * The `jobs` row is the only record of a long run. A run dies with the server
 * process (restart, laptop sleep) and nothing closes its row, so a `running`
 * row older than this reads as failed everywhere the code asks. The queue sweeps it at the same age, so a
 * run reads as over exactly when its hold on an RFP's rows ends (D-604).
 */
export const STALE_MS = 5 * 60_000;

export type JobRow = typeof jobs.$inferSelect;

const STALE_MESSAGE = "Stopped without finishing. Nothing reported back for 5 minutes, so the server probably restarted. Run it again.";

export function withExpiry(job: JobRow | undefined, now = Date.now()): JobRow | undefined {
  if (!job || (job.status !== "running" && job.status !== "queued")) return job;
  // The worker running a job vouches for it every few seconds (src/lib/chain/queue.ts).
  const beat = job.heartbeat_at ?? job.started_at ?? job.created_at;
  if (now - Date.parse(beat) < STALE_MS) return job;
  return { ...job, status: "failed", error: job.error ?? STALE_MESSAGE, progress_message: job.progress_message ?? STALE_MESSAGE };
}

/** The background job that drafts every question still without an answer. */
export const DRAFTING_KIND = "drafting";

export const isJobLive = (job: JobRow | undefined): boolean => job?.status === "running" || job?.status === "queued";

/**
 * Whether a job may still write. Stop ends a drafting run between drafts, so a cancelled drafting run
 * still finishes the draft it is on: it counts as live until its writer sets finished_at. A row whose
 * worker went quiet reads as stopped.
 */
export const drafterLive = (job: JobRow | undefined): boolean =>
  !!job && !job.finished_at && isJobLive(withExpiry(job.kind === DRAFTING_KIND && job.status === "cancelled" ? { ...job, status: "running" } : job));

/**
 * Opens a running row for work the caller runs itself or hands to `runDetached`. The app's own
 * background runs go through `enqueue` (src/lib/chain/queue.ts) instead.
 */
export function startJob(db: Db, values: { kind: string; rfp_id: string | null; correlation_id: string; progress_message: string; payload?: Record<string, unknown> }): JobRow {
  const at = new Date().toISOString();
  return db
    .insert(jobs)
    .values({ ...values, status: "running", progress: 0, attempts: 1, started_at: at, heartbeat_at: at })
    .returning()
    .get();
}

/** Marks the job failed unless something already closed it. Safe to call from any `finally`. */
export function failJobIfOpen(db: Db, job_id: string, error: unknown): void {
  const job = db.select().from(jobs).where(eq(jobs.job_id, job_id)).get();
  if (!job || !isJobLive(job)) return;
  // The job line is read by people; plainError logs the technical message.
  const message = typeof error === "string" ? error : plainError(error);
  db.update(jobs)
    .set({ status: "failed", progress_message: message, error: message, finished_at: new Date().toISOString() })
    .where(eq(jobs.job_id, job_id))
    .run();
}

/**
 * Starts `work` without awaiting it. Whatever it throws lands on the job row, never on the
 * request. The queue's worker vouches for it while it runs and settles it when it
 * ends, and a passing failure runs again through its kind.
 */
export function runDetached(db: Db, job_id: string, work: () => Promise<unknown>): void {
  track(db, job_id, work);
}
