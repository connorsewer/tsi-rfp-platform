"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * D-049. One decision from the review page, recorded like any trust decision (one ledger row,
 * one event, under the person). The batch id comes back for Undo. Nothing is held back: the
 * person is reading the entry itself. Defined once in `lib/library/library-actions.ts`.
 */
export const recordReview = serverAction("library_review_record", (content_item_id: string, input: { choice: string; note?: string; conditions?: string }) => ({ content_item_id, choice: input.choice, note: input.note ?? null, conditions: input.conditions ?? null }));
