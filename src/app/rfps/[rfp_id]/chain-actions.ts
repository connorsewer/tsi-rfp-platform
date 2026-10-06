"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { dismissStep, retryStep } from "@/lib/chain/steps";
import { writer } from "@/lib/shell/me";

export interface ChainActionResult {
  ok: boolean;
  message: string;
}

/** A5-08: Retry on the status line runs the stopped step again. */
export async function retryStepAction(rfp_id: string, job_id: string): Promise<ChainActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = retryStep(getDb(), gateway, rfp_id, job_id, gate.me.actorId);
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: r.ok, message: r.message };
}

/** A5-08: Dismiss takes a stopped step off the status line. */
export async function dismissStepAction(rfp_id: string, job_id: string): Promise<ChainActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = dismissStep(getDb(), rfp_id, job_id, gate.me.actorId);
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return r;
}
