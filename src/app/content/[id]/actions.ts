"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { editContentItem } from "@/lib/library/edit";
import { assignContentOwner } from "@/lib/library/owner";
import { createReviewRequest } from "@/lib/review/review-links";
import { emailLink, linkNote } from "@/lib/email/send";
import { recordTrustDecisionCore } from "@/lib/library/trust-decision-record";
import { keepSeparate } from "@/lib/retrieve/refine";
import { acting, reader } from "@/lib/shell/me";
import { acceptSuggestions, editAndApprove, replaceEntry, setEntryRecheck, setEntryTags, setEntryType } from "@/lib/library/entry-acts";
import type { TagField } from "@/lib/library/bulk-choices";
import { searchContent } from "@/lib/retrieve/search";
import { resolvePair, type PairAct } from "@/lib/library/compare";
import { RESTRICTED_REASONS, setRestricted, type RestrictedReason } from "@/lib/library/restricted";
import { isRetired } from "@/lib/domain/trust-sets";

export interface TrustDecisionActionResult {
  ok: boolean;
  message: string;
}

/**
 * Record trust decision (content-detail.md; always-human list: content promotion to trusted).
 * The only path is `promoteContentItem`, through `recordTrustDecisionCore`, which refuses an
 * empty actor or a missing required note before anything is written.
 */
export async function recordTrustDecision(
  content_item_id: string,
  input: { choice: string; note?: string; conditions?: string },
): Promise<TrustDecisionActionResult> {
  const result = recordTrustDecisionCore(getDb(), {
    content_item_id,
    choice: input.choice,
    actor_id: (await acting()),
    note: input.note,
    conditions: input.conditions,
  });
  if (result.ok) {
    revalidatePath(`/content/${content_item_id}`);
    revalidatePath("/content");
  }
  return { ok: result.ok, message: result.message };
}

/** Owner assignment (content-detail.md). Recorded as the demo actor with the reason, if any. */
export async function assignOwner(content_item_id: string, input: { owner_id: string | null; reason?: string }): Promise<TrustDecisionActionResult> {
  const result = assignContentOwner(getDb(), { content_item_id, owner_id: input.owner_id, actor_id: (await acting()), reason: input.reason });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/content/${content_item_id}`);
  revalidatePath("/content");
  return { ok: true, message: result.owner_id ? "Owner saved." : "Owner cleared." };
}

/** Writes the entry's next version. New words on an approved entry send it back to review. */
export async function saveContentEdit(
  content_item_id: string,
  input: { title: string; body: string; note?: string; base_version: number },
): Promise<TrustDecisionActionResult> {
  const result = editContentItem(getDb(), { content_item_id, title: input.title, body: input.body, note: input.note, base_version: input.base_version, actor_id: (await acting()) });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/content/${content_item_id}`);
  revalidatePath("/content");
  return { ok: true, message: result.demoted ? `Saved as version ${result.version}. It's back in review, since the approval covered the old words.` : `Saved as version ${result.version}.` };
}

/** D-018 link for one entry at its current version. With email on (D-142) the reviewer gets it by email. Trust doesn't change. */
export async function createItemReviewLink(
  content_item_id: string,
  input: { reviewer_person_id: string; requested_action?: string; due_at?: string },
): Promise<{ ok: boolean; message: string; path?: string; expires_at?: string; emailed_to?: string | null }> {
  const db = getDb();
  const result = createReviewRequest(db, {
    target_type: "content_item",
    target_id: content_item_id,
    reviewer_person_id: input.reviewer_person_id,
    requested_by: (await acting()),
    requested_action: input.requested_action,
    due_at: endOfDayOrNull(input.due_at),
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/content/${content_item_id}`);
  const r = result.request;
  const title = db.select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, content_item_id)).get()?.title;
  const mailed = await emailLink(db, { kind: "library_review", person_id: r.reviewer_person_id, path: result.path, requested_by: r.requested_by, review_ids: [r.review_id], due_at: r.due_at, expires_at: r.expires_at, topic: title });
  return { ok: true, message: `Link made. ${linkNote(mailed, "Nothing was sent.")}`, path: result.path, expires_at: r.expires_at, emailed_to: mailed.sent ? mailed.to : null };
}

/** D-047: a folded answer is not a duplicate. It goes back into drafting on its own. */
export async function keepSeparateEntry(content_item_id: string): Promise<{ ok: boolean; message: string }> {
  const r = await keepSeparate(getDb(), { content_item_id, actor_id: (await acting()) });
  if (!r.ok) return r;
  revalidatePath("/content", "layout");
  return { ok: true, message: "Kept separate. Drafting can use this answer again." };
}

function done(content_item_id: string, r: { ok: boolean; message: string }) {
  if (r.ok) {
    revalidatePath(`/content/${content_item_id}`);
    revalidatePath("/content");
  }
  return { ok: r.ok, message: r.message };
}

/** Audit L-13: topics or lines of business set on one entry. Recorded; the entry stays where it is in review. */
export async function setEntryTagsAction(content_item_id: string, input: { field: TagField; values: string[] }): Promise<TrustDecisionActionResult> {
  return done(content_item_id, setEntryTags(getDb(), { content_item_id, field: input.field, values: input.values, actor_id: (await acting()) }));
}

export async function setEntryTypeAction(content_item_id: string, content_type: string): Promise<TrustDecisionActionResult> {
  return done(content_item_id, setEntryType(getDb(), { content_item_id, content_type, actor_id: (await acting()) }));
}

/** Audit AE-3: the next recheck date and how often the entry comes round, set on the entry. */
export async function setEntryRecheckAction(content_item_id: string, input: { date?: string | null; cadence?: string | null }): Promise<TrustDecisionActionResult> {
  const actor_id = await acting();
  return done(content_item_id, setEntryRecheck(getDb(), { content_item_id, date: input.date, cadence: input.cadence, actor_id }));
}

/** D-141: mark the entry restricted, or lift the mark. Drafts may still cite it; each one says so. */
export async function setRestrictedAction(content_item_id: string, input: { restricted: boolean; reasons?: string[] }): Promise<TrustDecisionActionResult> {
  const reasons = (input.reasons ?? []).filter((r): r is RestrictedReason => (RESTRICTED_REASONS as readonly string[]).includes(r));
  if (input.restricted && !reasons.length) return { ok: false, message: "Pick what it holds." };
  return done(content_item_id, setRestricted(getDb(), { content_item_id, restricted: input.restricted, reasons, actor_id: await acting() }));
}

export async function acceptSuggestionsAction(content_item_id: string): Promise<TrustDecisionActionResult> {
  return done(content_item_id, acceptSuggestions(getDb(), { content_item_id, actor_id: (await acting()) }));
}

/** Audit L-17: new words on an approved entry, approved in the same act. */
export async function saveAndApprove(
  content_item_id: string,
  input: { title: string; body: string; note?: string; base_version: number },
): Promise<TrustDecisionActionResult> {
  return done(content_item_id, editAndApprove(getDb(), { content_item_id, ...input, actor_id: (await acting()) }));
}

/** Audit L-17: retire the entry as replaced by a newer one. */
export async function replaceWith(content_item_id: string, input: { replacement_id: string; note?: string }): Promise<TrustDecisionActionResult> {
  return done(content_item_id, replaceEntry(getDb(), { content_item_id, replacement_id: input.replacement_id, note: input.note, actor_id: (await acting()) }));
}

/** Entries a person can pick as the replacement: words match, still in use, not this one. */
export async function findEntries(content_item_id: string, query: string): Promise<Array<{ id: string; title: string; trust_status: string }>> {
  if (query.trim().length < 2 || !(await reader()).ok) return [];
  return searchContent(getDb(), { query, limit: 12 })
    .filter((h) => h.content_item_id !== content_item_id && !isRetired(h.trust_status))
    .slice(0, 8)
    .map((h) => ({ id: h.content_item_id, title: h.title, trust_status: h.trust_status }));
}

/** D-072 (audit L-04): settle two entries compared side by side. `a` is the entry the page was opened from. */
export async function resolvePairAction(a: string, b: string, input: { act: PairAct; merged_text?: string; base_version?: number }): Promise<TrustDecisionActionResult> {
  const r = await resolvePair(getDb(), { a, b, ...input, actor_id: (await acting()) });
  if (r.ok) {
    revalidatePath(`/content/${a}`);
    revalidatePath(`/content/${b}`);
    revalidatePath("/content");
  }
  return r;
}
