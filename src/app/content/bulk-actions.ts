"use server";

import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import type { TagField } from "@/lib/library/bulk";
import { previewReplace, type ReplaceOptions, type ReplacePreview } from "@/lib/library/replace";
import { reader } from "@/lib/shell/me";

/**
 * D-048. The Library's bulk changes, defined once in `lib/library/library-actions.ts` (WO-ask slice B).
 * Every one records under the person, entry by entry, through the same writers a one-entry change uses. `batch_id` comes back so the page can
 * offer Undo for the reversible ones.
 */
export interface BulkActionResult {
  ok: boolean;
  message: string;
  batch_id?: string;
  /** Owner, topics, line of business, review date and trust decisions can be undone straight after. */
  undoable?: boolean;
  held?: Array<{ id: string; title: string; why: string }>;
  path?: string;
  /** D-142: who the link went to by email, when it did. */
  emailed_to?: string | null;
}

export const bulkOwner = serverAction("library_bulk_set_owner", (input: { ids: string[]; owner_id: string | null; reason?: string }) => ({ content_item_ids: input.ids, owner_id: input.owner_id, reason: input.reason ?? null }));

export const bulkTags = serverAction("library_bulk_set_tags", (input: { ids: string[]; field: TagField; add: string[]; remove: string[]; reason?: string }) => ({ content_item_ids: input.ids, field: input.field, add: input.add, remove: input.remove, reason: input.reason ?? null }));

export const bulkReviewDate = serverAction("library_bulk_set_review_date", (input: { ids: string[]; date: string | null; reason?: string }) => ({ content_item_ids: input.ids, date: input.date, reason: input.reason ?? null }));

export const bulkDecision = serverAction("library_bulk_decide_trust", (input: { ids: string[]; choice: string; note?: string; conditions?: string }) => ({ content_item_ids: input.ids, choice: input.choice, note: input.note ?? null, conditions: input.conditions ?? null }));

export const undoBulk = serverAction("library_bulk_undo", (batch_id: string) => ({ batch_id }));

/** One review link for one reviewer over every picked entry (D-018 links, packet form). With email on (D-142) it goes by email. */
export const bulkSendForReview = serverAction("library_review_packet_send", (input: { ids: string[]; reviewer_person_id: string; note: string; due_at?: string }) => ({ content_item_ids: input.ids, reviewer_person_id: input.reviewer_person_id, note: input.note, due_at: input.due_at || null }));

export async function replacePreview(input: ReplaceOptions & { ids: string[] }): Promise<ReplacePreview | { error: string }> {
  const gate = await reader();
  if (!gate.ok) return { error: gate.message };
  return previewReplace(getDb(), input);
}

export const replaceApply = serverAction("library_replace_apply", (input: ReplaceOptions & { items: Array<{ id: string; version: number }>; note?: string }) => ({ find: input.find, replace: input.replace, matchCase: input.matchCase ?? null, wholeWord: input.wholeWord ?? null, titles: input.titles ?? null, items: input.items, note: input.note ?? null }));
