import { and, eq, isNull, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { answer_comments } from "@/lib/domain/schema";
import { findQuote } from "./anchor";

/**
 * D-204: the open threads a proposed change settles, for "Accept and resolve" (Connor, 14 Oct):
 * each open thread on the question whose words are in the change's base and are not in the words
 * it would save. A thread on the whole answer, or on words the change leaves alone, stays for a
 * person to resolve on its own.
 */
export function threadsOnChange(db: Db, requirement_id: string, base: string, saved: string): string[] {
  const roots = db
    .select({ comment_id: answer_comments.comment_id, thread_id: answer_comments.thread_id, quote: answer_comments.anchor_quote })
    .from(answer_comments)
    .where(and(eq(answer_comments.requirement_id, requirement_id), eq(answer_comments.state, "open"), isNull(answer_comments.withdrawn_at), ne(answer_comments.anchor_quote, "")))
    .all()
    .filter((r) => r.comment_id === r.thread_id);
  return roots.filter((r) => findQuote(base, r.quote) && !findQuote(saved, r.quote)).map((r) => r.thread_id);
}
