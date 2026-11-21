"use server";

import { getDb } from "@/lib/domain/db";
import { isRetired } from "@/lib/domain/trust-sets";
import { serverAction } from "@/lib/actions/server";
import type { TagField } from "@/lib/library/bulk-choices";
import type { PairAct } from "@/lib/library/compare";
import { searchContent } from "@/lib/retrieve/search";
import { reader } from "@/lib/shell/me";

/**
 * A library entry's buttons. Each act is defined once in `lib/library/library-actions.ts`; these keep the arguments the page hands over and turn them into the
 * definition's input.
 */

export interface TrustDecisionActionResult {
  ok: boolean;
  message: string;
}

/** A recheck field as the page sends it: undefined keeps it, null or "" clears it. */
const keepOrClear = (v: string | null | undefined) => (v === undefined ? null : v || "none");

/**
 * Record trust decision (content-detail.md; always-human list: content promotion to trusted).
 * The only path is `promoteContentItem`, through `recordTrustDecisionCore`, which refuses an
 * empty actor or a missing required note before anything is written.
 */
export const recordTrustDecision = serverAction("library_entry_decide_trust", (content_item_id: string, input: { choice: string; note?: string; conditions?: string }) => ({ content_item_id, choice: input.choice, note: input.note ?? null, conditions: input.conditions ?? null }));

export const assignOwner = serverAction("library_entry_set_owner", (content_item_id: string, input: { owner_id: string | null; reason?: string }) => ({ content_item_id, owner_id: input.owner_id, reason: input.reason ?? null }));
/** D-554. The page's person picker hands over `owner_id`, whichever role it names; here it is the writer. */
export const setEntryWriterAction = serverAction("library_entry_set_writer", (content_item_id: string, input: { owner_id: string | null; reason?: string }) => ({ content_item_id, writer_id: input.owner_id }));

/** Writes the entry's next version. New words on an approved entry send it back to review. */
export const saveContentEdit = serverAction("library_entry_edit", (content_item_id: string, input: { title: string; body: string; note?: string; base_version: number }) => ({ content_item_id, title: input.title, body: input.body, note: input.note ?? null, base_version: input.base_version }));

/** D-018 link for one entry at its current version. With email on (D-142) the reviewer gets it by email. Trust doesn't change. */
export const createItemReviewLink = serverAction("library_entry_review_link", (content_item_id: string, input: { reviewer_person_id: string; requested_action?: string; due_at?: string }) => ({ content_item_id, reviewer_person_id: input.reviewer_person_id, requested_action: input.requested_action ?? null, due_at: input.due_at || null }));

/** D-047: a folded answer is not a duplicate. It goes back into drafting on its own. */
export const keepSeparateEntry = serverAction("library_entry_keep_separate", (content_item_id: string) => ({ content_item_id }));

/** Topics or lines of business set on one entry. Recorded; the entry stays where it is in review. */
export const setEntryTagsAction = serverAction("library_entry_set_tags", (content_item_id: string, input: { field: TagField; values: string[] }) => ({ content_item_id, field: input.field, values: input.values }));

export const setEntryTypeAction = serverAction("library_entry_set_type", (content_item_id: string, content_type: string) => ({ content_item_id, content_type }));

/** The next recheck date and how often the entry comes round, set on the entry. */
export const setEntryRecheckAction = serverAction("library_entry_set_recheck", (content_item_id: string, input: { date?: string | null; cadence?: string | null }) => ({ content_item_id, date: keepOrClear(input.date), cadence: keepOrClear(input.cadence) }));

/** D-141: mark the entry restricted, or lift the mark. Drafts may still cite it; each one says so. */
export const setRestrictedAction = serverAction("library_entry_set_restricted", (content_item_id: string, input: { restricted: boolean; reasons?: string[] }) => ({ content_item_id, restricted: input.restricted, reasons: input.reasons ?? null }));

/** D-213: whether the entry was written for one client, or null to follow the tagging pass's read again. */
export const setOneClientAction = serverAction("library_entry_set_one_client", (content_item_id: string, one_client: boolean | null) => ({ content_item_id, one_client }));

/** D-213: a document's entity and person, as the importer read them from its file name, corrected. */
export const setDocumentDetailsAction = serverAction("library_document_set_details", (content_item_id: string, input: { entity?: "TSI" | "TSI Canada"; person?: string | null }) => ({
  content_item_id,
  entity: input.entity ?? null,
  person: keepOrClear(input.person),
}));

/** D-213: the date a document is good through; null for no expiry. */
export const setValidThroughAction = serverAction("library_document_set_valid_through", (content_item_id: string, valid_through: string | null) => ({ content_item_id, valid_through: valid_through || "none" }));

export const acceptSuggestionsAction = serverAction("library_entry_accept_suggestions", (content_item_id: string) => ({ content_item_id }));

/** New words on an approved entry, approved in the same act. */
export const saveAndApprove = serverAction("library_entry_edit_approve", (content_item_id: string, input: { title: string; body: string; note?: string; base_version: number }) => ({ content_item_id, title: input.title, body: input.body, note: input.note ?? null, base_version: input.base_version }));

/** Retire the entry as replaced by a newer one. */
export const replaceWith = serverAction("library_entry_replace", (content_item_id: string, input: { replacement_id: string; note?: string }) => ({ content_item_id, replacement_id: input.replacement_id, note: input.note ?? null }));

/** Entries a person can pick as the replacement: words match, still in use, not this one. */
export async function findEntries(content_item_id: string, query: string): Promise<Array<{ id: string; title: string; trust_status: string }>> {
  if (query.trim().length < 2 || !(await reader()).ok) return [];
  return searchContent(getDb(), { query, limit: 12 })
    .filter((h) => h.content_item_id !== content_item_id && !isRetired(h.trust_status))
    .slice(0, 8)
    .map((h) => ({ id: h.content_item_id, title: h.title, trust_status: h.trust_status }));
}

/** D-072: settle two entries compared side by side. `a` is the entry the page was opened from. */
export const resolvePairAction = serverAction("library_pair_resolve", (a: string, b: string, input: { act: PairAct; merged_text?: string; base_version?: number }) => ({ a, b, act: input.act, merged_text: input.merged_text ?? null, base_version: input.base_version ?? null }));
