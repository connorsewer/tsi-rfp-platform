import type { BuyerRef } from "@/lib/extract/row-name";

/** D-102. Client-safe: no database here, so the Q&A view can import it. */

/**
 * The drafts as one numbered list to paste into the portal or an email. Each line names the
 * RFP's own question number, or its words when it has none (D-660), so the buyer can place it.
 */
export function questionsToSend(drafts: Array<{ buyer_ref: BuyerRef | null; question_text: string }>, rfpName?: string | null): string {
  const lines = drafts.map((q, i) => `${i + 1}. ${q.buyer_ref ? `Regarding ${/^\d/.test(q.buyer_ref) ? `question ${q.buyer_ref}` : q.buyer_ref}: ` : ""}${q.question_text.replace(/\s*\n\s*/g, " ")}`);
  return [rfpName ? `Questions regarding ${rfpName}` : null, ...lines].filter(Boolean).join("\n");
}
