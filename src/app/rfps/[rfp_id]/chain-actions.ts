"use server";

import { serverAction } from "@/lib/actions/server";

/** The status line's acts on a stopped step (A5-08), defined once in `lib/chain/step-actions.ts`. */
export interface ChainActionResult {
  ok: boolean;
  message: string;
}

/** A5-08: Retry on the status line runs the stopped step again. */
export const retryStepAction = serverAction("chain_step_retry", (rfp_id: string, job_id: string) => ({ rfp_id, job_id }));

/** A5-08: Dismiss takes a stopped step off the status line. */
export const dismissStepAction = serverAction("chain_step_dismiss", (rfp_id: string, job_id: string) => ({ rfp_id, job_id }));
