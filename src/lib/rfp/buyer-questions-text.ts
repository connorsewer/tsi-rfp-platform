/** D-102. Client-safe: no database here, so the Q&A view can import it. */

/**
 * The drafts as one numbered list to paste into the portal or an email. Each line names the
 * RFP's own question number, so the buyer can place it.
 */
export function questionsToSend(drafts: Array<{ label: string | null; question_text: string }>, rfpName?: string | null): string {
  const lines = drafts.map((q, i) => `${i + 1}. ${q.label ? `Regarding ${/^\d/.test(q.label) ? `question ${q.label}` : q.label}: ` : ""}${q.question_text.replace(/\s*\n\s*/g, " ")}`);
  return [rfpName ? `Questions regarding ${rfpName}` : null, ...lines].filter(Boolean).join("\n");
}
