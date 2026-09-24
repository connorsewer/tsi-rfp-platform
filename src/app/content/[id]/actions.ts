"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { editContentItem } from "@/lib/library/edit";
import { assignContentOwner } from "@/lib/library/owner";
import { createReviewRequest } from "@/lib/review/review-links";
import { recordTrustDecisionCore } from "@/lib/library/trust-decision-record";
import { keepSeparate } from "@/lib/retrieve/refine";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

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
    actor_id: DEMO_ACTOR_ID,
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
  const result = assignContentOwner(getDb(), { content_item_id, owner_id: input.owner_id, actor_id: DEMO_ACTOR_ID, reason: input.reason });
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
  const result = editContentItem(getDb(), { content_item_id, title: input.title, body: input.body, note: input.note, base_version: input.base_version, actor_id: DEMO_ACTOR_ID });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/content/${content_item_id}`);
  revalidatePath("/content");
  return { ok: true, message: result.demoted ? `Saved as version ${result.version}. It's back in review, since the approval covered the old words.` : `Saved as version ${result.version}.` };
}

/** D-018 link for one entry at its current version. Nothing sends; trust doesn't change. */
export async function createItemReviewLink(
  content_item_id: string,
  input: { reviewer_person_id: string; requested_action?: string; due_at?: string },
): Promise<{ ok: boolean; message: string; path?: string; expires_at?: string }> {
  const result = createReviewRequest(getDb(), {
    target_type: "content_item",
    target_id: content_item_id,
    reviewer_person_id: input.reviewer_person_id,
    requested_by: DEMO_ACTOR_ID,
    requested_action: input.requested_action,
    due_at: endOfDayOrNull(input.due_at),
  });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/content/${content_item_id}`);
  return { ok: true, message: "Link made. Nothing was sent.", path: result.path, expires_at: result.request.expires_at };
}

/** D-047: a folded answer is not a duplicate. It goes back into drafting on its own. */
export async function keepSeparateEntry(content_item_id: string): Promise<{ ok: boolean; message: string }> {
  const r = await keepSeparate(getDb(), { content_item_id, actor_id: DEMO_ACTOR_ID });
  if (!r.ok) return r;
  revalidatePath("/content", "layout");
  return { ok: true, message: "Kept separate. Drafting can use this answer again." };
}
