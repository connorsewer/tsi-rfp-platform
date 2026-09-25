import type { Db } from "@/lib/domain/db";
import { isJobLive } from "@/lib/extract/jobs";
import { compareActs, openActs, type Act, type Viewer } from "@/lib/today/acts";
import { STEP_NAME, STEP_PATH, STEP_WORKING, stepJobs, type StepKind } from "./steps";

/**
 * D-067. What the stage bar's status line reads: the step running now, a step that stopped,
 * and the act the RFP waits on a person for. Plain data, so the line is a client component
 * that can toast when a step it watched lands.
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
  /** The newest step that stopped, when nothing newer of its kind succeeded and it's recent. */
  failed: ChainJob | null;
  /** The act this RFP waits on a person for. */
  waiting: { title: string; href: string } | null;
  /** Every step job, so the line can tell which one just landed. */
  jobs: ChainJob[];
}

const RECENT_MS = 30 * 60_000;

/** `acts`: this RFP's open acts when the caller already read them (the RFP layout does, for The RFP drawer). */
export function chainStatus(db: Db, rfp_id: string, actor_id: string | Viewer, now: Date = new Date(), acts?: Act[]): ChainStatus {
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
  const failed =
    jobs.find((j) => {
      if (j.status !== "failed") return false;
      const at = raw.get(j.job_id)?.finished_at ?? raw.get(j.job_id)?.created_at;
      return !!at && now.getTime() - Date.parse(at) < RECENT_MS;
    }) ?? null;
  const act = running ? null : (acts ?? openActs(db, actor_id, now)).filter((a) => a.rfpId === rfp_id).sort(compareActs)[0];
  return { running, failed, waiting: act ? { title: act.title, href: act.href } : null, jobs };
}
