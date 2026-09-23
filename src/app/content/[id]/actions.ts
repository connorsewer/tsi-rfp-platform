"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { recordTrustDecisionCore } from "@/lib/library/trust-decision";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export interface TrustDecisionActionResult {
  ok: boolean;
  message: string;
}

/**
 * Record trust decision (content-detail.md; always-human list: content promotion to trusted).
 * The only path is `promoteContentItem`, through `recordTrustDecisionCore`, which refuses an
 * empty actor or a missing required note before anything is written.
 */
export async function recordTrustDecision(
  content_item_id: string,
  input: { choice: string; note?: string; conditions?: string },
): Promise<TrustDecisionActionResult> {
  const result = recordTrustDecisionCore(getDb(), {
    content_item_id,
    choice: input.choice,
    actor_id: DEMO_ACTOR_ID,
    note: input.note,
    conditions: input.conditions,
  });
  if (result.ok) {
    revalidatePath(`/content/${content_item_id}`);
    revalidatePath("/content");
  }
  return { ok: result.ok, message: result.message };
}
