"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { checkAnswer } from "@/lib/draft/check-answer";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { countVerdicts, rollupName } from "@/components/tsi/governance-map";

export interface GovernanceActionResult {
  ok: boolean;
  message: string;
}

/**
 * Runs every check over one answer: each sentence against its sources, then the four governance checks. Its own file, not the
 * drafting page's `actions.ts`, so the draft module and this one never collide.
 */
export async function runGovernanceChecks(rfp_id: string, response_item_id: string): Promise<GovernanceActionResult> {
  try {
    // AI plan phase 1: every sentence against its sources too, not only numbers and promises.
    const { citations, governance } = await checkAnswer(getDb(), gateway, response_item_id, `governance-${response_item_id}-${Date.now()}`);
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    // A-03: the result in words, without the risk score or the judge.
    const tail = governance.fallback ? " The figures were matched by value alone this time; run the checks again later for a full read." : "";
    return {
      ok: true,
      message: `Checks done: ${rollupName(countVerdicts([...citations.flags, ...governance.flags])).toLowerCase()}.${tail}`,
    };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}
