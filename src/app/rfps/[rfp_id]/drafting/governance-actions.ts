"use server";

import { eq } from "drizzle-orm";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";

/**
 * Runs every check over one answer: each sentence against its sources, then the four governance checks. Its own file, not the
 * drafting page's `actions.ts`, so the draft module and this one never collide. Audit D-03: the checks run in the background
 * and the page refreshes while they do. Defined once in `lib/draft/drafting-actions.ts` (WO-ask S2e-2), charged to the person.
 */
export interface GovernanceActionResult {
  ok: boolean;
  message: string;
}

/** The question and version a page's version id names, as the definition takes them. */
function versionAt(response_item_id: string) {
  const row = getDb().select({ requirement_id: response_items.requirement_id, version: response_items.version }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  return { requirement_id: row?.requirement_id ?? "", version: row?.version ?? null };
}

export const runGovernanceChecks = serverAction("answer_run_checks", (rfp_id: string, response_item_id: string) => ({ rfp_id, ...versionAt(response_item_id) }));
