import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, response_items, sme_questions } from "@/lib/domain/schema";
import { expertReplyId } from "./expert-replies";

/**
 * D-077. Library entries written as an answer to this very requirement: an expert's answer to it,
 * or its approved answer, added to the library from the Inbox (`origin_ref` names the source).
 * Drafting prefers them over anything else that matches. An expert reply not yet filed counts
 * too, by its snapshot id (retrieve/expert-replies.ts).
 */
export function ownAnswerIds(db: Db, requirement_id: string): Set<string> {
  const smeIds = db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(eq(sme_questions.requirement_id, requirement_id)).all().map((r) => r.id);
  const answerIds = db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).all().map((r) => r.id);
  const sources = [
    ...(smeIds.length ? [and(eq(content_items.origin, "sme_answer"), inArray(content_items.origin_ref, smeIds))] : []),
    ...(answerIds.length ? [and(eq(content_items.origin, "rfp_answer"), inArray(content_items.origin_ref, answerIds))] : []),
  ];
  if (!sources.length) return new Set();
  const replies = smeIds.map(expertReplyId);
  return new Set([...replies, ...db.select({ id: content_items.content_item_id }).from(content_items).where(or(...sources)).all().map((r) => r.id)]);
}
