"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { runGovernance } from "@/lib/governance/run";

export interface GovernanceActionResult {
  ok: boolean;
  message: string;
}

/**
 * Runs the four governance checks over one drafted answer. Its own file, not the
 * drafting page's `actions.ts`, so the draft module and this one never collide.
 */
export async function runGovernanceChecks(rfp_id: string, response_item_id: string): Promise<GovernanceActionResult> {
  try {
    const result = await runGovernance(getDb(), gateway, response_item_id, `governance-${response_item_id}-${Date.now()}`);
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    const { green, amber, red, blocked } = result.counts;
    const tail = result.fallback ? " The judge was unavailable, so numbers were matched by value alone." : "";
    return {
      ok: true,
      message: `${result.flags.length} flags: ${green} green, ${amber} amber, ${red} red, ${blocked} blocked. Risk ${result.risk_score.toFixed(1)} of 5.${tail}`,
    };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}
