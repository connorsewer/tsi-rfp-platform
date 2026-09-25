"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { checkInBackground, isChecking } from "@/lib/draft/check-answer";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { writer } from "@/lib/shell/me";

export interface GovernanceActionResult {
  ok: boolean;
  message: string;
}

/**
 * Runs every check over one answer: each sentence against its sources, then the four governance checks. Its own file, not the
 * drafting page's `actions.ts`, so the draft module and this one never collide. Audit D-03: the checks run in the background
 * and the page refreshes while they do, so leaving the page loses nothing and the button never holds a request open.
 */
export async function runGovernanceChecks(rfp_id: string, response_item_id: string): Promise<GovernanceActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    if (isChecking(getDb(), response_item_id)) return { ok: true, message: "The checks are already reading this version." };
    checkInBackground(getDb(), gateway, response_item_id);
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    return { ok: true, message: "Checking each sentence against its sources, then the numbers and promises." };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}
