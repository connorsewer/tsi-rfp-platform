"use server";

import { serverAction } from "@/lib/actions/server";
import type { SendResult } from "@/lib/review/link-actions";

/**
 * write-library-used.md "Send for review", and audit W-15's send to each entry's owner. Both are
 * defined once (`lib/review/link-actions.ts`); these keep the arguments Library used hands over.
 */
export type SendForReviewResult = SendResult;

/** One review link per entry, to one reviewer (D-018), emailed when email is on (D-142). */
export const sendForReview = serverAction("review_link_send_entries", (rfp_id: string, input: { content_item_ids: string[]; reviewer_person_id: string; due_at?: string; note: string }) => ({ rfp_id, content_item_ids: input.content_item_ids, reviewer_person_id: input.reviewer_person_id, due_at: input.due_at ?? null, note: input.note }));

/** One packet link per owner (D-048); entries with no owner go to the fallback, when one is given. */
export const sendToOwners = serverAction("review_link_send_to_owners", (rfp_id: string, input: { content_item_ids: string[]; fallback_person_id?: string; due_at?: string; note: string }) => ({ rfp_id, content_item_ids: input.content_item_ids, fallback_person_id: input.fallback_person_id || null, due_at: input.due_at ?? null, note: input.note }));
