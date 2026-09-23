"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { draftResponse, draftingRefusal } from "@/lib/draft/draft";
import { checkCitations } from "@/lib/draft/citation-check";
import { DRAFTS_PER_CLICK, draftAll, latestDraftingJob, requirementsNeedingDraft } from "@/lib/draft/batch";
import { isJobLive, runDetached, startJob } from "@/lib/extract/jobs";
import { startFromLastTime } from "@/lib/write/last-time";

export interface DraftActionResult {
  ok: boolean;
  message: string;
}

/** Draft one answer, then read every claim back against the sources it cites. */
export async function draftOneAnswer(rfp_id: string, requirement_id?: string): Promise<DraftActionResult> {
  if (!requirement_id) return { ok: false, message: "Pick a requirement first." };
  const db = getDb();
  const correlation_id = `draft-${requirement_id}-${Date.now()}`;
  try {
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
  } catch (err) {
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    return { ok: false, message: (err as Error).message };
  }
}

/**
 * Starts the next few question drafts and returns at once. The run takes
 * minutes, so it goes on without the request; the page reads the `jobs` row.
 */
export async function draftRemainingAnswers(rfp_id: string): Promise<DraftActionResult> {
  try {
    const db = getDb();
    const refusal = draftingRefusal(db, rfp_id);
    if (refusal) return { ok: false, message: refusal };
    if (isJobLive(latestDraftingJob(db, rfp_id))) return { ok: false, message: "A drafting run is already going. Its progress is on this page." };
    const count = Math.min(requirementsNeedingDraft(db, rfp_id).length, DRAFTS_PER_CLICK);
    if (count === 0) return { ok: false, message: "Every question has a draft." };

    const correlation_id = `draft-all-${rfp_id}-${Date.now()}`;
    const job = startJob(db, { kind: "drafting", rfp_id, correlation_id, progress_message: `${count} to draft` });
    runDetached(db, job.job_id, () => draftAll(db, gateway, rfp_id, correlation_id, { limit: DRAFTS_PER_CLICK, job_id: job.job_id }));
    return { ok: true, message: `Drafting ${count} in the background. This page updates as each one lands.` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

/** D-025: matched questions start from what was sent to this client last time. No model call. */
export async function startFromLastTimeAction(rfp_id: string, actor_id: string): Promise<DraftActionResult> {
  const result = startFromLastTime(getDb(), { rfp_id, actor_id });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}
