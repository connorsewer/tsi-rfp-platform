"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { recordExpertAnswer, recordReview } from "@/lib/review/review-links";

export interface RecordReviewResult {
  ok: boolean;
  message: string;
}

/** The actor is the reviewer named on the request, never whoever holds the link (D-018). */
export async function recordReviewAction(
  token: string,
  input: { action: string; reason?: string; conditions?: string; edited_text?: string; requested_domain?: string },
): Promise<RecordReviewResult> {
  const result = recordReview(getDb(), { token, ...input });
  if (!result.ok) return { ok: false, message: result.message };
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
