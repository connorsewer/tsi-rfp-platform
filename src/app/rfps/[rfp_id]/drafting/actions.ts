"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { draftResponse } from "@/lib/draft/draft";
import { checkCitations } from "@/lib/draft/citation-check";
import { draftAll } from "@/lib/draft/batch";

export interface DraftActionResult {
  ok: boolean;
  message: string;
}

/**
 * ponytail: ten per click, not the whole queue. One misclick on a 294-requirement
 * package would otherwise run the provider to its ceiling. Click again to continue.
 */
const PER_CLICK = 10;

/** Draft one answer, then read every claim back against the sources it cites. */
export async function draftOneAnswer(rfp_id: string, requirement_id?: string): Promise<DraftActionResult> {
  if (!requirement_id) return { ok: false, message: "Pick a requirement first." };
  const db = getDb();
  const correlation_id = `draft-${requirement_id}-${Date.now()}`;
  const drafted = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id });
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  revalidatePath(`/rfps/${rfp_id}/requirements`);
  if (drafted.status !== "ok" || !drafted.response_item) return { ok: false, message: drafted.reason ?? "No draft." };

  const check = await checkCitations(db, gateway, drafted.response_item.response_item_id, correlation_id);
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  const counts = check.flags.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.verdict]: (acc[f.verdict] ?? 0) + 1 }), {});
  return {
    ok: true,
    message: `Version ${drafted.response_item.version}, ${drafted.response_item.claims.length} claims: ${counts.green ?? 0} green, ${counts.amber ?? 0} amber, ${counts.red ?? 0} red. $${(drafted.cost_usd + check.cost_usd).toFixed(4)}.`,
  };
}

/** Drafts the next batch of question requirements that have no response yet. */
export async function draftRemainingAnswers(rfp_id: string): Promise<DraftActionResult> {
  const result = await draftAll(getDb(), gateway, rfp_id, `draft-all-${rfp_id}-${Date.now()}`, { limit: PER_CLICK });
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  revalidatePath(`/rfps/${rfp_id}/requirements`);
  const tail = result.remaining > 0 ? ` ${result.remaining} still have no draft. Run it again to continue.` : " Every question has a draft.";
  if (result.stopped_reason) return { ok: false, message: `${result.stopped_reason}${tail}` };
  return {
    ok: true,
    message: `${result.drafted} drafted${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}, $${result.cost_usd.toFixed(4)}.${tail}`,
  };
}
