"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { recordExpertAnswer, recordReview } from "@/lib/review/review-links";
import { gateway } from "@/lib/ai-gateway/index";
import { checkInBackground } from "@/lib/draft/check-answer";
import { recordRouteAnswer } from "@/lib/intake/route-link";

export interface RecordReviewResult {
  ok: boolean;
  message: string;
}

/** The actor is the reviewer named on the request, never whoever holds the link (D-018). */
export async function recordReviewAction(
  token: string,
  input: { action: string; reason?: string; conditions?: string; edited_text?: string; requested_domain?: string },
): Promise<RecordReviewResult> {
  const db = getDb();
  const result = recordReview(db, { token, ...input });
  if (!result.ok) return { ok: false, message: result.message };
  // An expert's edit is a new version: its checks start at once, like any other edit.
  if (result.request.result_response_item_id) checkInBackground(db, gateway, result.request.result_response_item_id);
  revalidatePath(`/r/${token}`);
  if (result.request.rfp_id) {
    revalidatePath(`/rfps/${result.request.rfp_id}/drafting`);
    revalidatePath(`/rfps/${result.request.rfp_id}/review`);
  }
  return { ok: true, message: result.message };
}

/** Audit E-01. The expert's answer to a drafted question, recorded as the reviewer named on the link. */
export async function recordExpertAnswerAction(token: string, answer: string): Promise<RecordReviewResult> {
  const result = recordExpertAnswer(getDb(), { token, answer_text: answer });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/r/${token}`);
  if (result.request.rfp_id) {
    revalidatePath(`/rfps/${result.request.rfp_id}`, "layout");
  }
  return { ok: true, message: result.message };
}

/** D-176. A routed person's answer: pursue, pass, or someone else, recorded under their name. */
export async function recordRouteAnswerAction(token: string, answer: string, note: string): Promise<RecordReviewResult> {
  const result = recordRouteAnswer(getDb(), { token, answer, note });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/r/${token}`);
  revalidatePath("/", "layout");
  return { ok: true, message: result.message };
}
