"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { createReviewRequest, revokeReviewRequest } from "@/lib/review/review-links";
import { acting } from "@/lib/shell/me";
import { emailLink, linkNote } from "@/lib/email/send";

export interface ReviewLinkActionResult {
  ok: boolean;
  message: string;
  /** Present once, right after the link is made: the token is never stored in clear. */
  path?: string;
  expires_at?: string;
  /** D-142: who the link went to by email, when it did. */
  emailed_to?: string | null;
}

/** D-018. Makes a review link for one answer version. With email on (D-142) the reviewer gets it by email; otherwise the maker pastes it. */
export async function createReviewLink(
  rfp_id: string,
  response_item_id: string,
  input: { reviewer_person_id: string; requested_action?: string; due_at?: string },
): Promise<ReviewLinkActionResult> {
  const due = endOfDayOrNull(input.due_at);
  const db = getDb();
  const result = createReviewRequest(db, {
    target_type: "response_item",
    target_id: response_item_id,
    reviewer_person_id: input.reviewer_person_id,
    requested_by: (await acting()),
    requested_action: input.requested_action,
    due_at: due,
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}/review`);
  const r = result.request;
  const mailed = await emailLink(db, { kind: "answer_review", person_id: r.reviewer_person_id, path: result.path, requested_by: r.requested_by, review_ids: [r.review_id], rfp_id: r.rfp_id, due_at: r.due_at, expires_at: r.expires_at, topic: r.requested_action });
  return { ok: true, message: `Link made. ${linkNote(mailed, "Nothing was sent.")}`, path: result.path, expires_at: r.expires_at, emailed_to: mailed.sent ? mailed.to : null };
}

export async function withdrawReviewLink(rfp_id: string, review_id: string): Promise<ReviewLinkActionResult> {
  const result = revokeReviewRequest(getDb(), { review_id, actor_id: (await acting()) });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}/review`);
  return { ok: true, message: result.message };
}
