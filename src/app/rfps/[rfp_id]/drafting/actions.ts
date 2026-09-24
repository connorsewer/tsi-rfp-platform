"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { draftResponse, draftingRefusal } from "@/lib/draft/draft";
import { checkAnswer, checkInBackground } from "@/lib/draft/check-answer";
import { eq } from "drizzle-orm";
import { response_items } from "@/lib/domain/schema";
import { draftAll, latestDraftingJob, requirementsNeedingDraft, stopDrafting } from "@/lib/draft/batch";
import { isJobLive, runDetached, startJob } from "@/lib/extract/jobs";
import { startFromLastTime } from "@/lib/write/last-time";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { countVerdicts, rollupName } from "@/components/tsi/governance-map";
import { approveCleanAnswers, cleanAnswerIds } from "@/lib/write/clean-approve";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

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

    const check = await checkAnswer(db, gateway, drafted.response_item.response_item_id, correlation_id);
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    const sentences = check.citations.flags.length;
    // A-03: the verdicts in words; the cost stays in Activity.
    return {
      ok: true,
      message: `Drafted version ${drafted.response_item.version}. ${sentences} ${sentences === 1 ? "sentence" : "sentences"} read against the sources, then the numbers and promises: ${rollupName(countVerdicts([...check.citations.flags, ...check.governance.flags])).toLowerCase()}.`,
    };
  } catch (err) {
    revalidatePath(`/rfps/${rfp_id}/drafting`);
    return { ok: false, message: plainError(err) };
  }
}

/**
 * Starts drafting every question still without a draft and returns at once (audit W-04). The run
 * takes minutes, so it goes on without the request; the page reads the `jobs` row and offers Stop.
 */
export async function draftRemainingAnswers(rfp_id: string): Promise<DraftActionResult> {
  try {
    const db = getDb();
    const refusal = draftingRefusal(db, rfp_id);
    if (refusal) return { ok: false, message: refusal };
    if (isJobLive(latestDraftingJob(db, rfp_id))) return { ok: false, message: "A drafting run is already going. Its progress is on this page." };
    const count = requirementsNeedingDraft(db, rfp_id).length;
    if (count === 0) return { ok: false, message: "Every question the library can answer has a draft." };

    const correlation_id = `draft-all-${rfp_id}-${Date.now()}`;
    const job = startJob(db, { kind: "drafting", rfp_id, correlation_id, progress_message: `${count} to draft` });
    runDetached(db, job.job_id, () => draftAll(db, gateway, rfp_id, correlation_id, { job_id: job.job_id }));
    return { ok: true, message: `Drafting ${count} in the background. This page updates as each one lands, and Stop ends the run after the current draft.` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

/** W-04: ends the drafting run after the draft in progress. What it drafted stays. */
export async function stopDraftingRun(rfp_id: string): Promise<DraftActionResult> {
  const stopped = stopDrafting(getDb(), rfp_id);
  revalidatePath(`/rfps/${rfp_id}/drafting`);
  return stopped ? { ok: true, message: "Stopping after the draft in progress. The drafts so far stay." } : { ok: false, message: "No drafting run is going." };
}

/** D-025: matched questions start from what was sent to this client last time. No model call. */
export async function startFromLastTimeAction(rfp_id: string, actor_id: string): Promise<DraftActionResult> {
  const db = getDb();
  const before = new Set(db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all().map((r) => r.id));
  const result = startFromLastTime(db, { rfp_id, actor_id });
  // Answers carried over from last time are new versions here, so they are checked like any other.
  for (const { id } of db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()) {
    if (!before.has(id)) checkInBackground(db, gateway, id, () => revalidatePath(`/rfps/${rfp_id}`, "layout"));
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return result;
}

/** Audit W-10. Approves every clean answer, each on its own record; re-read at the moment of approval. */
export async function approveCleanAnswersAction(rfp_id: string): Promise<DraftActionResult> {
  const db = getDb();
  const ids = cleanAnswerIds(db, rfp_id);
  if (!ids.length) return { ok: false, message: "No answer is clean right now. Each needs a read." };
  const { approved } = approveCleanAnswers(db, rfp_id, DEMO_ACTOR_ID, ids);
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return approved
    ? { ok: true, message: `Approved ${approved} clean ${approved === 1 ? "answer" : "answers"} as Nikki Parker, each on its own record.` }
    : { ok: false, message: "None could be approved. Open them one at a time." };
}
