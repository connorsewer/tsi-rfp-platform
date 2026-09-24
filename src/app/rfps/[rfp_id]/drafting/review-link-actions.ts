"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { createReviewRequest, revokeReviewRequest } from "@/lib/review/review-links";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export interface ReviewLinkActionResult {
  ok: boolean;
  message: string;
  /** Present once, right after the link is made: the token is never stored in clear. */
  path?: string;
  expires_at?: string;
}

/** D-018. Makes a review link for one answer version. Nothing sends: the maker pastes it. */
export async function createReviewLink(
  rfp_id: string,
  response_item_id: string,
  input: { reviewer_person_id: string; requested_action?: string; due_at?: string },
): Promise<ReviewLinkActionResult> {
  const due = endOfDayOrNull(input.due_at);
  const result = createReviewRequest(getDb(), {
    target_type: "response_item",
    target_id: response_item_id,
    reviewer_person_id: input.reviewer_person_id,
    requested_by: DEMO_ACTOR_ID,
    requested_action: input.requested_action,
    due_at: due,
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}/review`);
  return { ok: true, message: "Link made. Nothing was sent.", path: result.path, expires_at: result.request.expires_at };
}

export async function withdrawReviewLink(rfp_id: string, review_id: string): Promise<ReviewLinkActionResult> {
  const result = revokeReviewRequest(getDb(), { review_id, actor_id: DEMO_ACTOR_ID });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}/review`);
  return { ok: true, message: result.message };
}
