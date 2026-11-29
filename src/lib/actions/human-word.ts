/**
 * Why each confirm act waits for a person's press (D-570). A confirm act runs only from a person's own
 * press: on its page, or on the always-human card in Ask. Each one names its reason here, so moving an
 * act to `do` with Undo (plan step F) is a change of one line that a reviewer reads, and an act that is
 * a person's word by rule 12 or D-181's line never moves by accident.
 */

/** AGENTS.md rule 12: the always-human list. Each is a form a person submits, with their rationale. */
export const RULE_12 = {
  pursue_decision: "Decide whether TSI pursues an RFP.",
  executive_override: "Change a decision already recorded, over the person who made it.",
  tier_override: "Set or change an RFP's support tier.",
  pre_decision_work: "Authorize work before the pursue decision.",
  pricing_exception: "Approve a price outside TSI's pricing rules.",
  legal_exception: "Accept a legal term outside TSI's standard terms.",
  compliance_claim: "Claim a compliance fact or certification, or that a gate is met.",
  trusted_promotion: "Make library words trusted, or record them as replaced.",
  submission: "Authorize what is submitted, or say nothing more is required.",
  outcome_mismatch: "Resolve an outcome that the CRM and Signet record differently.",
} as const;

/** D-181's line beyond rule 12: a person's word that an AI never gives for them. */
export const HUMAN_LINE = {
  approval: "Approve words as TSI's, or put an expert's words in the bid.",
  send: "Send, share or withdraw something outside Signet: an expert's link, a review link, the CRM.",
  attest: "Sign off that a person read or checked something.",
  record_of_word: "Record what someone outside the team said or decided: an expert, the buyer, an outcome.",
} as const;

/** Not a person's word: the act waits only because nothing takes it back yet. Plan step F gives each a reverser and makes it `do`. */
export const NO_WAY_BACK_YET = "no_way_back_yet" as const;

export type HumanReason = keyof typeof RULE_12 | keyof typeof HUMAN_LINE | typeof NO_WAY_BACK_YET;

/** Every confirm act, by name, with its reason. A test holds it to the registry both ways. */
export const CONFIRM_REASON: Readonly<Record<string, HumanReason>> = {
  // Rule 12.
  bid_decision_record: "pursue_decision",
  intake_review: "pursue_decision",
  bid_decision_revise: "executive_override",
  plan_confirm: "tier_override",
  plan_set_tier: "tier_override",
  pre_decision_authorize: "pre_decision_work",
  gate_record: "compliance_claim",
  gate_record_suggested: "compliance_claim",
  fact_change_value: "compliance_claim",
  fact_adopt_proposal: "compliance_claim",
  // TSI's compliance word in the buyer's matrix and in the buyer's own sheet.
  matrix_comply: "compliance_claim",
  sheet_mark: "compliance_claim",
  library_entry_decide_trust: "trusted_promotion",
  library_bulk_decide_trust: "trusted_promotion",
  library_review_record: "trusted_promotion",
  library_entry_edit_approve: "trusted_promotion",
  library_entry_replace: "trusted_promotion",
  library_pair_resolve: "trusted_promotion",
  library_add_approved_proposal: "trusted_promotion",
  submission_no_artifacts: "submission",
  outcome_resolve_mismatch: "outcome_mismatch",
  // D-181's line.
  answer_approve: "approval",
  answer_approve_clean: "approval",
  answer_approve_without_expert: "approval",
  answer_add_words: "approval",
  change_accept_approve: "approval",
  use_expert_copy: "approval",
  fact_wording_apply: "approval",
  go_no_go_link: "send",
  go_no_go_unlink: "send",
  go_no_go_note: "send",
  sme_question_expert_set: "send",
  sme_question_send: "send",
  sme_questions_send_to_expert: "send",
  gate_ask_experts: "send",
  review_link_send_entries: "send",
  review_link_send_to_owners: "send",
  review_link_create: "send",
  review_link_withdraw: "send",
  buyer_questions_mark_sent: "send",
  recheck_packet_make: "send",
  intake_route_link_again: "send",
  library_entry_review_link: "send",
  library_review_packet_send: "send",
  expert_document_send: "send",
  expert_document_new_link: "send",
  expert_page_new: "send",
  expert_page_stop: "send",
  form_send: "send",
  final_qa_sign_off: "attest",
  package_attest: "attest",
  stage_checks_confirm: "attest",
  rfp_requirements_confirm: "attest",
  requirement_words_confirm: "attest",
  instruction_confirm: "attest",
  requirement_check: "attest",
  extracted_field_confirm: "attest",
  artifact_mark_provided: "attest",
  fact_confirm: "attest",
  sme_answer_record: "record_of_word",
  buyer_answer_record: "record_of_word",
  addendum_answer_record: "record_of_word",
  outcome_record: "record_of_word",
  rfp_settle_past_deadline: "record_of_word",
  submission_receipt_take_back: "record_of_word",
  // Plan step F, one area at a time, each area's list approved by Connor.
  // It also records the other rows Not a gate, close to the rule that an AI never decides gates: name that when the gates list goes to Connor.
  gate_make_one_choice: NO_WAY_BACK_YET,
  matrix_link: NO_WAY_BACK_YET,
  answer_cover: NO_WAY_BACK_YET,
  answer_choose_option: NO_WAY_BACK_YET,
  artifact_link: NO_WAY_BACK_YET,
  department_member_add: NO_WAY_BACK_YET,
  extracted_field_not_stated: NO_WAY_BACK_YET,
  library_document_set_valid_through: NO_WAY_BACK_YET,
  // D-563 PR B: not a person's word (it writes a draft cell, as an answer edit does), and its saved version already has Undo; step F makes it `do`.
  answer_field_set: NO_WAY_BACK_YET,
};

/** Whether a confirm act is a person's own word (rule 12 or D-181's line), and so never runs from an AI's call. */
export const isHumanWord = (act: string): boolean => {
  const r = CONFIRM_REASON[act];
  return r !== undefined && r !== NO_WAY_BACK_YET;
};
