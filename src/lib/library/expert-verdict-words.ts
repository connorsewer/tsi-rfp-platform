/** D-071. Client-safe words for what an expert did through a review link. */

export type VerdictAction = "approve_accurate" | "approve_with_conditions" | "edit_and_approve" | "return_for_clarification" | "mark_unsupported" | "ask_other_domain";

export const VERDICT_WORDS: Record<VerdictAction, string> = {
  approve_accurate: "approved it as written",
  approve_with_conditions: "approved it with conditions",
  edit_and_approve: "edited and approved it",
  return_for_clarification: "sent it back with a question",
  mark_unsupported: "said TSI cannot support or deliver it",
  ask_other_domain: "asked another subject area to review it",
};
