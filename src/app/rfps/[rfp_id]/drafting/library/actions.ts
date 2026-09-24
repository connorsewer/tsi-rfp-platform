"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { createReviewRequest } from "@/lib/review/review-links";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export interface SendForReviewResult {
  ok: boolean;
  message: string;
  /** One link per item that got a request, shown once: tokens are never stored in clear. */
  links?: Array<{ content_item_id: string; path: string }>;
  failed?: Array<{ content_item_id: string; message: string }>;
}

/**
 * write-library-used.md "Send for review". One review request per library item (D-018
 * links, target content_item). Sends nothing and never changes trust_status: promotion
 * stays a person's act in the library's review (rule 12).
 */
export async function sendForReview(rfp_id: string, input: { content_item_ids: string[]; reviewer_person_id: string; due_at?: string; note: string }): Promise<SendForReviewResult> {
  const note = input.note.trim();
  if (!input.content_item_ids.length) return { ok: false, message: "Select items to send." };
  if (!input.reviewer_person_id) return { ok: false, message: "Choose a reviewer." };
  if (!note) return { ok: false, message: "Say what the reviewer should check." };
  const due = endOfDayOrNull(input.due_at);
  const db = getDb();
  const links: NonNullable<SendForReviewResult["links"]> = [];
  const failed: NonNullable<SendForReviewResult["failed"]> = [];
  for (const id of input.content_item_ids) {
    const r = createReviewRequest(db, { target_type: "content_item", target_id: id, reviewer_person_id: input.reviewer_person_id, requested_by: DEMO_ACTOR_ID, requested_action: note, due_at: due });
    if (r.ok) links.push({ content_item_id: id, path: r.path });
    else failed.push({ content_item_id: id, message: r.message });
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  const n = links.length;
  return {
    ok: n > 0,
    message: n ? `${n} ${n === 1 ? "item" : "items"} sent for review as Nikki Parker. Nothing was emailed.` : (failed[0]?.message ?? "Nothing was sent for review."),
    links,
    failed,
  };
}
