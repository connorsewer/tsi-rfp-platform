"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { runGovernance } from "@/lib/governance/run";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { countVerdicts, rollupName } from "@/components/tsi/governance-map";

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
    // A-03: the result in words, without the risk score or the judge.
    const tail = result.fallback ? " The figures were matched by value alone this time; run the checks again later for a full read." : "";
    return {
      ok: true,
      message: `Checks done: ${rollupName(countVerdicts(result.flags)).toLowerCase()}.${tail}`,
    };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}
