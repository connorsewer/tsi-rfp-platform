"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { bulkAssignOwner, bulkRetag, bulkSetReviewDate, bulkTrustDecision, undoBulkChange, type TagField } from "@/lib/library/bulk";
import { createReviewPacket } from "@/lib/library/recheck-packets";
import { emailLink, linkNote } from "@/lib/email/send";
import { applyReplace, previewReplace, type ReplaceOptions, type ReplacePreview } from "@/lib/library/replace";
import { acting, reader } from "@/lib/shell/me";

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
  /** D-142: who the link went to by email, when it did. */
  emailed_to?: string | null;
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

/** One review link for one reviewer over every picked entry (D-018 links, packet form). With email on (D-142) it goes by email. */
export async function bulkSendForReview(input: { ids: string[]; reviewer_person_id: string; note: string; due_at?: string }): Promise<BulkActionResult> {
  const note = input.note.trim().replace(/\.?$/, ".");
  if (!input.reviewer_person_id) return { ok: false, message: "Choose a reviewer." };
  if (note === ".") return { ok: false, message: "Say what the reviewer should check." };
  const db = getDb();
  const requested_by = await acting();
  const r = createReviewPacket(db, {
    content_item_ids: input.ids,
    reviewer_person_id: input.reviewer_person_id,
    requested_by,
    ask: (i, n) => `${note} It is ${i} of ${n} in this review.`,
    due_at: endOfDayOrNull(input.due_at),
  });
  if (!r.ok) return r;
  revalidatePath("/content", "layout");
  const mailed = await emailLink(db, { kind: "library_review", person_id: input.reviewer_person_id, path: r.path, requested_by, review_ids: r.review_ids, count: r.count, due_at: endOfDayOrNull(input.due_at), expires_at: r.expires_at });
  return { ok: true, message: `One link for ${r.count} ${r.count === 1 ? "entry" : "entries"}. ${linkNote(mailed, "Nothing was emailed.")}`, path: r.path, emailed_to: mailed.sent ? mailed.to : null };
}

export async function replacePreview(input: ReplaceOptions & { ids: string[] }): Promise<ReplacePreview | { error: string }> {
  const gate = await reader();
  if (!gate.ok) return { error: gate.message };
  return previewReplace(getDb(), input);
}

export async function replaceApply(input: ReplaceOptions & { items: Array<{ id: string; version: number }>; note?: string }): Promise<BulkActionResult> {
  const r = done(applyReplace(getDb(), { ...input, actor_id: (await acting()) }));
  return r.ok ? { ok: true, message: r.message, batch_id: r.batch_id } : r;
}
