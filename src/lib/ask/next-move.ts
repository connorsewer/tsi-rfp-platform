import type { Act, ActKind } from "@/lib/today/acts";

/**
 * R5b: the ghost next move in Ask's composer, one sentence the person can take with Tab. Until
 * WO-ask step 4's next-moves rules exist, it comes from this person's open acts on the page's RFP
 * (Today's own list), never from a model. Each sentence is the app's, says "this RFP", and asks Ask
 * to read; the acts on the always-human list, and those only a person takes on their page, have none
 * (oversight's six conditions, /mnt/project-files/ask-next-level/ghost-conditions.md).
 */
export const NEXT_MOVE = {
  assign_owner: "Who could own this RFP?",
  confirm_fields: "Which fields on this RFP still need confirming?",
  draft_assigned: "Which sections of this RFP are mine to draft?",
  section_returned: "What came back on my sections of this RFP?",
  addendum_review: "What did the latest addendum change on this RFP?",
  stage_checks: "Which checks on this RFP are still open?",
  send_buyer_questions: "Which buyer questions on this RFP are ready to send?",
  start_final_qa: "What's left before final QA on this RFP?",
  waiting_sme: "Which expert questions on this RFP are still waiting?",
  waiting_buyer: "What are we waiting on the buyer for on this RFP?",
} as const satisfies Partial<Record<ActKind, string>>;

/**
 * The kinds with no ghost, each with its reason. The type takes every kind NEXT_MOVE leaves out, so a
 * new kind of act doesn't compile until it is placed in one list or the other.
 */
export const NO_NEXT_MOVE: Readonly<Record<Exclude<ActKind, keyof typeof NEXT_MOVE>, string>> = {
  decide_gates: "always-human: a gate is a person's call",
  record_decision: "always-human: whether to pursue",
  assign_tier: "always-human: tier assignment",
  approve_plan: "always-human: approving",
  review_section: "always-human: approving an answer",
  review_answers: "always-human: approving an answer",
  recheck_override: "always-human: overriding a check",
  approve_dispatch: "always-human: approving",
  attest_package: "always-human: attesting",
  sign_off_final_qa: "always-human: signing off",
  authorize_submission: "always-human: authorizing submission",
  record_receipt: "always-human: recording the outcome",
  confirm_sent: "always-human: recording the outcome",
  crm_create: "a CRM write waits on its own preview and press",
  crm_match: "a CRM link is a person's call",
  agent_request: "an agent's ask for an always-human act",
  classify_intake: "not on an RFP",
  routed_intake: "not on an RFP",
  library_review: "not on an RFP; trust is always-human",
  recheck_library: "not on an RFP",
  source_changed: "not on an RFP",
  expert_verdicts: "not on an RFP",
  renew_documents: "not on an RFP",
  directory_gaps: "not on an RFP",
  check_freshness: "not on an RFP",
  background_stalled: "not on an RFP",
  sign_in_locked: "not on an RFP",
};

/** The ghost for this RFP: the first of the person's open acts on it, in Today's order, that has one. */
export function nextMove(acts: readonly Pick<Act, "kind" | "rfpId">[], rfp_id: string | null): string | null {
  if (!rfp_id) return null;
  const moves: Partial<Record<ActKind, string>> = NEXT_MOVE;
  const act = acts.find((a) => a.rfpId === rfp_id && moves[a.kind]);
  return act ? (moves[act.kind] ?? null) : null;
}
