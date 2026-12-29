import { and, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs as jobRows } from "@/lib/domain/schema";
import { isJobLive, withExpiry, type JobRow } from "@/lib/extract/jobs";
import { latestDraftingJob } from "@/lib/draft/batch";
import { CHECKS_KIND } from "@/lib/draft/check-answer";
import { count } from "@/lib/format/count";
import { compareActs, openActs, isMyMove, isReminder, type Act, type Viewer } from "@/lib/today/acts";
import { STEP_NAME, STEP_PATH, STEP_WORKING, stepJobs, type StepKind } from "./steps";

/**
 * D-067. What the stage bar's status line reads: the step running now, a step that stopped,
 * and the act the RFP waits on a person for. Plain data, so the line is a client component
 * that can toast when a step it watched lands. It is the one place that says the AI is
 * working on this RFP, so drafting runs and answer checks are on it too, and Fields and The RFP
 * drawer read their extraction status from it.
 */
export interface ChainJob {
  job_id: string;
  kind: StepKind;
  /** "The inventory", "Extraction". */
  name: string;
  status: "running" | "succeeded" | "failed";
  /** While running, what it's doing; after, its result or its error, in words. */
  message: string;
  href: string;
  /** When it finished, for a toast on a step that landed between two reads. */
  finishedAt: string | null;
}

export interface ChainStatus {
  running: ChainJob | null;
  /** "Drafting 12 answers, 3 done", while a drafting run goes. */
  drafting: string | null;
  /** Answers whose checks are waiting or running. */
  checking: number;
  /** The drafting run and the checks those two lines stand for, by job, so one that ends as another starts still shows. */
  runs: string[];
  /** The newest step that stopped, until it runs again or a person dismisses it. */
  failed: ChainJob | null;
  /** The act this RFP waits on a person for. */
  waiting: { id: string; title: string; href: string } | null;
  /** Every step job, so the line can tell which one just landed. */
  jobs: ChainJob[];
}

/** The line's running, drafting, checking and stopped parts: jobs only, no acts. What the stage bar polls while a step runs (D-557). */
export type ChainProgress = Omit<ChainStatus, "waiting">;

/** `acts`: this RFP's open acts when the caller already read them (the RFP layout does, for The RFP drawer). */
export function chainStatus(db: Db, rfp_id: string, viewer: Viewer, now: Date = new Date(), acts?: Act[]): ChainStatus {
  const progress = chainProgress(db, rfp_id);
  const busy = !!progress.running || !!progress.drafting || progress.checking > 0;
  const act = busy ? null : (acts ?? openActs(db, viewer, now)).filter((a) => a.rfpId === rfp_id && isMyMove(a) && !isReminder(a)).sort(compareActs)[0];
  return { ...progress, waiting: act ? { id: act.id, title: act.title, href: act.href } : null };
}

export function chainProgress(db: Db, rfp_id: string): ChainProgress {
  const jobs: ChainJob[] = stepJobs(db, rfp_id).map((j) => {
    const kind = j.kind as StepKind;
    const live = isJobLive(j);
    return {
      job_id: j.job_id,
      kind,
      name: STEP_NAME[kind],
      status: live ? "running" : j.status === "succeeded" ? "succeeded" : "failed",
      message: live ? j.progress_message || STEP_WORKING[kind] : j.status === "succeeded" ? j.progress_message || `${STEP_NAME[kind]} is done.` : j.error || j.progress_message || "Stopped without finishing.",
      href: `/rfps/${rfp_id}/${STEP_PATH[kind]}`,
      finishedAt: live ? null : j.finished_at,
    };
  });
  const raw = new Map(stepJobs(db, rfp_id).map((j) => [j.job_id, j] as const));
  const running = jobs.find((j) => j.status === "running") ?? null;
  // A failure stays until the step runs again (a newer job of its kind) or a person dismisses it. A stopped
  // extraction is also over once Read the RFP again has finished since: that read the package (Read this file reads one file).
  const reread = (j: ChainJob) =>
    j.kind === "extraction" &&
    !!j.finishedAt &&
    db
      .select({ payload: jobRows.payload })
      .from(jobRows)
      .where(and(eq(jobRows.rfp_id, rfp_id), eq(jobRows.kind, "reread"), eq(jobRows.status, "succeeded"), gt(jobRows.finished_at, j.finishedAt)))
      .all()
      .some((r) => !r.payload.package_item_id);
  const failed = jobs.find((j) => j.status === "failed" && raw.get(j.job_id)?.status !== "cancelled" && !raw.get(j.job_id)?.payload.dismissed_at && !reread(j)) ?? null;
  const draftRun = latestDraftingJob(db, rfp_id);
  const drafter = draftRun && isJobLive(draftRun) ? draftRun : null;
  const checks = liveChecks(db, rfp_id);
  return { running, drafting: drafter && draftingLine(drafter), checking: checks.length, runs: [...(drafter ? [drafter.job_id] : []), ...checks].sort(), failed, jobs };
}

/** "Drafting 12 answers, 3 done", from the live drafting run's own row. */
function draftingLine(job: Pick<JobRow, "payload" | "progress">): string {
  const queued = Number((job.payload as { queued?: number }).queued) || 0;
  if (!queued) return "Drafting answers";
  const done = Math.round(job.progress * queued);
  return `Drafting ${count(queued, "answer")}${done ? `, ${done} done` : ""}`;
}

function liveChecks(db: Db, rfp_id: string): string[] {
  return db
    .select()
    .from(jobRows)
    .where(and(eq(jobRows.rfp_id, rfp_id), eq(jobRows.kind, CHECKS_KIND), inArray(jobRows.status, ["queued", "running"])))
    .all()
    .filter((j) => withExpiry(j)?.status !== "failed")
    .map((j) => j.job_id);
}
