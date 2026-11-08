/** D-102. Client-safe: no database here, so the Q&A view can import it. */

/**
 * The drafts as one numbered list to paste into the portal or an email. Each line names the
 * RFP's own question number, so the buyer can place it.
 */
export function questionsToSend(drafts: Array<{ buyer_label: string | null; question_text: string }>, rfpName?: string | null): string {
  // D-433: only the buyer's own number. A row the buyer did not number has a Signet name, which the buyer never sees.
  const lines = drafts.map((q, i) => `${i + 1}. ${q.buyer_label ? `Regarding ${/^\d/.test(q.buyer_label) ? `question ${q.buyer_label}` : q.buyer_label}: ` : ""}${q.question_text.replace(/\s*\n\s*/g, " ")}`);
  return [rfpName ? `Questions regarding ${rfpName}` : null, ...lines].filter(Boolean).join("\n");
}
