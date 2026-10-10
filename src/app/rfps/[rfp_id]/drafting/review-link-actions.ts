"use server";

import { serverAction } from "@/lib/actions/server";
import type { LinkResult } from "@/lib/review/link-actions";

/** D-018 review links on one answer, defined once in `lib/review/link-actions.ts`: made on Draft, withdrawn on Review. */
export type ReviewLinkActionResult = LinkResult;

/** Makes a review link for one answer version. With email on (D-142) the reviewer gets it by email; otherwise the maker pastes it. */
export const createReviewLink = serverAction("review_link_create", (rfp_id: string, response_item_id: string, input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => ({ rfp_id, response_item_id, reviewer_person_id: input.reviewer_person_id, requested_action: input.requested_action ?? null, due_at: input.due_at ?? null }));

/** Withdraws an open link: it stops opening at once. */
export const withdrawReviewLink = serverAction("review_link_withdraw", (rfp_id: string, review_id: string) => ({ rfp_id, review_id }));
