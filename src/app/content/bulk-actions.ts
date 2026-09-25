"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { bulkAssignOwner, bulkRetag, bulkSetReviewDate, bulkTrustDecision, undoBulkChange, type TagField } from "@/lib/library/bulk";
import { createReviewPacket } from "@/lib/library/recheck-packets";
import { applyReplace, previewReplace, type ReplaceOptions, type ReplacePreview } from "@/lib/library/replace";
import { acting } from "@/lib/shell/me";

/**
 * D-048. The Library's bulk changes. Every one records under the demo actor, entry by entry,
 * through the same writers a one-entry change uses. `batch_id` comes back so the page can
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
}

const done = <T extends { ok: boolean; message: string }>(r: T): T => {
  if (r.ok) revalidatePath("/content", "layout");
  return r;
};

export async function bulkOwner(input: { ids: string[]; owner_id: string | null; reason?: string }): Promise<BulkActionResult> {
  const r = done(bulkAssignOwner(getDb(), { ...input, actor_id: (await acting()) }));
  return r.ok ? { ok: true, message: r.message, batch_id: r.batch_id, undoable: true } : r;
}

export async function bulkTags(input: { ids: string[]; field: TagField; add: string[]; remove: string[]; reason?: string }): Promise<BulkActionResult> {
  const r = done(bulkRetag(getDb(), { ...input, actor_id: (await acting()) }));
  return r.ok ? { ok: true, message: r.message, batch_id: r.batch_id, undoable: true } : r;
}

export async function bulkReviewDate(input: { ids: string[]; date: string | null; reason?: string }): Promise<BulkActionResult> {
  const r = done(bulkSetReviewDate(getDb(), { ...input, actor_id: (await acting()) }));
  return r.ok ? { ok: true, message: r.message, batch_id: r.batch_id, undoable: true } : r;
}

export async function bulkDecision(input: { ids: string[]; choice: string; note?: string; conditions?: string }): Promise<BulkActionResult> {
  const r = done(bulkTrustDecision(getDb(), { ...input, actor_id: (await acting()) }));
  return r.ok ? { ok: true, message: r.message, batch_id: r.batch_id, held: r.held, undoable: true } : r;
}

export async function undoBulk(batch_id: string): Promise<BulkActionResult> {
  return done(undoBulkChange(getDb(), { batch_id, actor_id: (await acting()) }));
}

/** One review link for one reviewer over every picked entry (D-018 links, packet form). Nothing sends. */
export async function bulkSendForReview(input: { ids: string[]; reviewer_person_id: string; note: string; due_at?: string }): Promise<BulkActionResult> {
  const note = input.note.trim().replace(/\.?$/, ".");
  if (!input.reviewer_person_id) return { ok: false, message: "Choose a reviewer." };
  if (note === ".") return { ok: false, message: "Say what the reviewer should check." };
  const r = createReviewPacket(getDb(), {
    content_item_ids: input.ids,
    reviewer_person_id: input.reviewer_person_id,
    requested_by: (await acting()),
    ask: (i, n) => `${note} It is ${i} of ${n} in this review.`,
    due_at: endOfDayOrNull(input.due_at),
  });
  if (!r.ok) return r;
  revalidatePath("/content", "layout");
  return { ok: true, message: `One link for ${r.count} ${r.count === 1 ? "entry" : "entries"}. Nothing was emailed.`, path: r.path };
}

export async function replacePreview(input: ReplaceOptions & { ids: string[] }): Promise<ReplacePreview | { error: string }> {
  return previewReplace(getDb(), input);
}

export async function replaceApply(input: ReplaceOptions & { items: Array<{ id: string; version: number }>; note?: string }): Promise<BulkActionResult> {
  const r = done(applyReplace(getDb(), { ...input, actor_id: (await acting()) }));
  return r.ok ? { ok: true, message: r.message, batch_id: r.batch_id } : r;
}
