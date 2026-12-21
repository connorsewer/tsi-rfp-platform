import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import type { Db } from "@/lib/domain/db";
import { isJobLive } from "@/lib/extract/jobs";
import { dismissStep, retryStep, STEP_NAME, stepJobs, type StepKind } from "./steps";

/**
 * The status line's Retry and Dismiss on a stopped step, defined once. Both go on a card: Retry runs the step's model again, charged to whoever presses it, and
 * Dismiss writes no event Undo could reverse (the job row keeps who dismissed it). The page's
 * buttons name the stopped job; Ask leaves it out and the act takes the step the status line shows.
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const input = z.object({ rfp_id, job_id: z.string().nullish().describe("The stopped job's id from the status line's button, or null for the step stopped on the RFP's status line.") });

const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

/** The step stopped on the status line, as `chainStatus` reads it: the newest failure nobody dismissed and nothing ran again over. */
function stoppedStep(db: Db, id: string) {
  return stepJobs(db, id).find((j) => !isJobLive(j) && j.status === "failed" && !j.payload.dismissed_at) ?? null;
}

/** The stopped job a caller means: the one its button names, while it is still the one stopped, or else the one the line shows. */
function target(db: Db, i: { rfp_id: string; job_id?: string | null }) {
  const job = stoppedStep(db, i.rfp_id);
  return job && (!i.job_id || i.job_id === job.job_id) ? job : null;
}

/** Which of the stopped step's two acts the card is for. */
type StepAct = "retry" | "dismiss";

function preview(db: Db, i: { rfp_id: string; job_id?: string | null }, act: StepAct): ActionPreview | ActionRefusal {
  const job = target(db, i);
  if (!job) return refusal("step_not_stopped");
  const name = STEP_NAME[job.kind as StepKind];
  return {
    says: act === "retry" ? `Run ${name.replace(/^The /, "the ")} again` : `Take ${name.replace(/^The /, "the ")} off the status line`,
    shows: { step: name, stopped: job.error ?? null },
    versions: { [`jobs:${job.job_id}`]: digest(job.status, job.payload.dismissed_at ?? null) },
  };
}

export const STEP_ACTIONS = {
  chain_step_retry: defineAction({
    name: "chain_step_retry",
    title: "Run a stopped step again",
    describe: "Runs the step stopped on the RFP's status line again, in a background run.",
    class: "do",
    who: "writer",
    undo: "none",
    input,
    preview: (i, { db }) => preview(db, i, "retry"),
    lasting: "The step runs its model again, charged to you, and its result replaces what it last left.",
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const job = target(db, i);
      if (!job) return refusal("step_not_stopped");
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      const r = retryStep(db, await gatewayOf(gateway), i.rfp_id, job.job_id, principal.actor_id);
      return { ok: r.ok, message: r.message };
    },
  }),

  chain_step_dismiss: defineAction({
    name: "chain_step_dismiss",
    title: "Dismiss a stopped step",
    describe: "Takes the step stopped on the RFP's status line off the line, without running it again.",
    class: "do",
    who: "writer",
    undo: "none",
    input,
    preview: (i, { db }) => preview(db, i, "dismiss"),
    lasting: "The stopped step leaves the status line, and only running it again from its page brings its result back.",
    run: (i, { db, principal }): Said => {
      const job = target(db, i);
      if (!job) return refusal("step_not_stopped");
      return dismissStep(db, i.rfp_id, job.job_id, principal.actor_id);
    },
  }),
};
