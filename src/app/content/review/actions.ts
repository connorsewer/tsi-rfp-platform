"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { bulkTrustDecision } from "@/lib/library/bulk";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

/**
 * D-046. One decision from the review page, recorded like any trust decision (one ledger row,
 * one event, under the person). The batch id comes back for Undo. Nothing is held back: the
 * person is reading the entry itself.
 */
export async function recordReview(content_item_id: string, input: { choice: string; note?: string; conditions?: string }): Promise<{ ok: boolean; message: string; batch_id?: string }> {
  const r = bulkTrustDecision(getDb(), { ids: [content_item_id], ...input, actor_id: DEMO_ACTOR_ID, hold: false });
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/content", "layout");
  return { ok: true, message: r.message.replace(/ 1 entry\./, "."), batch_id: r.batch_id };
}
