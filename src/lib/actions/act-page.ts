/**
 * Where a person takes each defined act Ask doesn't run for everyone: the line and confirm acts, and
 * a super admin's. By the page's route. Ask's manual lists it under Who does it, and an agent's
 * request for a confirm act opens it (D-189). A new act of those kinds adds its line here.
 */
export const ACT_PAGE: Record<string, string> = {
  plan_confirm: "/rfps/[rfp_id]/plan",
  plan_set_kickoff_questions: "/rfps/[rfp_id]/plan",
  plan_set_tier: "/rfps/[rfp_id]/plan",
  submission_authorize: "/rfps/[rfp_id]/submission",
  submission_record_receipt: "/rfps/[rfp_id]/submission",
  submission_receipt_take_back: "/rfps/[rfp_id]/submission",
  submission_receipt_put_back: "/rfps/[rfp_id]/submission",
  // D-298: Comply and a link are confirm acts on the matrix; approving its notes is a line act there.
  matrix_comply: "/rfps/[rfp_id]/drafting/matrix",
  matrix_link: "/rfps/[rfp_id]/drafting/matrix",
  // D-567: which rows an answer covers is a matrix link per row.
  answer_cover: "/rfps/[rfp_id]/drafting/matrix",
  matrix_note_approve: "/rfps/[rfp_id]/drafting/matrix",
  go_no_go_link: "/rfps/[rfp_id]/decision/summary",
  go_no_go_unlink: "/rfps/[rfp_id]/decision/summary",
  go_no_go_note: "/rfps/[rfp_id]/decision/summary",
  sme_question_draft: "/rfps/[rfp_id]/review",
  gate_record: "/rfps/[rfp_id]/requirements",
  gate_ask_experts: "/rfps/[rfp_id]/requirements",
  // D-523: a tick is a person's word that they read the row; an agent may only ask them to tick it there.
  requirement_check: "/rfps/[rfp_id]/requirements",
  // D-270: Send to an expert and a new link for a document, from Requirements.
  expert_document_send: "/rfps/[rfp_id]/requirements",
  expert_document_new_link: "/rfps/[rfp_id]/requirements",
  artifact_mark_provided: "/rfps/[rfp_id]/requirements",
  // D-412: the person chooses the place and the expert on Forms and exhibits.
  artifact_link: "/rfps/[rfp_id]/requirements",
  form_send: "/rfps/[rfp_id]/requirements",
  gate_make_one_choice: "/rfps/[rfp_id]/requirements",
  gate_make_one_choice_undo: "/rfps/[rfp_id]/requirements",
  use_expert_copy: "/rfps/[rfp_id]/review",
  use_expert_copy_undo: "/rfps/[rfp_id]/review",
  rfp_requirements_confirm: "/rfps/[rfp_id]/requirements",
  requirement_words_confirm: "/rfps/[rfp_id]/requirements",
  answer_approve_clean: "/rfps/[rfp_id]/drafting",
  answer_revise_version: "/rfps/[rfp_id]/drafting",
  owner_undo_batch: "/rfps/[rfp_id]/drafting",
  destinations_read_undo: "/rfps/[rfp_id]/requirements",
  requirement_split_undo: "/rfps/[rfp_id]/requirements",
  requirement_join_undo: "/rfps/[rfp_id]/requirements",
  // Upload-to-draft P2: Undo on the toast after a group press on Start, or Mark as on Requirements.
  requirement_set_kinds_undo: "/rfps/[rfp_id]/requirements",
  // Upload-to-draft P2b-2: Undo of marking the suggested gates, on Start, Today or the Gates filter.
  gate_record_suggested: "/rfps/[rfp_id]/requirements",
  gate_record_suggested_undo: "/rfps/[rfp_id]/requirements",
  gate_set_group_undo: "/rfps/[rfp_id]/requirements",
  requirement_move_undo: "/rfps/[rfp_id]/requirements",
  // D-575: Undo on the toast after a format change, on Draft › Proposal (Ask has no view of that page, so Draft's).
  set_document_format_undo: "/rfps/[rfp_id]/drafting",
  rfp_save_details_undo: "/rfps/[rfp_id]/drafting",
  destinations_confirm_undo: "/rfps/[rfp_id]/requirements",
  destination_set_rows_undo: "/rfps/[rfp_id]/requirements",
  // D-524: Undo on the toast after Take off the list, on Files and checks.
  requirement_take_off_dropped_undo: "/rfps/[rfp_id]/package",
  // Undo of adding files, on the Add files result, and the toast's Undo of that.
  package_files_remove: "/rfps/[rfp_id]/package",
  package_files_remove_undo: "/rfps/[rfp_id]/package",
  change_accept_approve: "/rfps/[rfp_id]/drafting/changes",
  change_decide: "/rfps/[rfp_id]/drafting/changes",
  // D-233: a picture from a Word copy is decided on its upload's Changes from Word, never in Ask.
  word_picture_decide: "/rfps/[rfp_id]/export/changes/[import_id]",
  // Review links, and the registry's super-admin acts (listed for a writer too).
  review_link_create: "/rfps/[rfp_id]/drafting",
  review_link_send_entries: "/rfps/[rfp_id]/drafting/library",
  review_link_send_to_owners: "/rfps/[rfp_id]/drafting/library",
  review_link_withdraw: "/rfps/[rfp_id]/review",
  fact_confirm: "/content/facts",
  fact_set_owner: "/content/facts",
  fact_change_value: "/content/facts",
  fact_delete: "/content/facts",
  fact_section_add: "/content/facts",
  fact_section_rename: "/content/facts",
  fact_section_reorder: "/content/facts",
  fact_section_remove: "/content/facts",
  fact_section_place: "/content/facts",
  fact_section_undo: "/content/facts",
  fact_wording_apply: "/content/facts",
  fact_wording_undo: "/content/facts",
  fact_adopt_proposal: "/content/facts",
  fact_dismiss_proposal: "/content/facts",
  fact_set_details: "/content/facts",
  // D-213: a document's date, which can make an expired file read as current.
  library_document_set_valid_through: "/content/[id]",
  // An answer's approval and its words, an expert question's link and answer, and Q&A's records of what the buyer was sent and said.
  answer_approve: "/rfps/[rfp_id]/drafting",
  answer_approve_without_expert: "/rfps/[rfp_id]/drafting",
  answer_edit: "/rfps/[rfp_id]/drafting",
  answer_add_words: "/rfps/[rfp_id]/drafting",
  // D-422: a rewrite proposed on an older version is redone on the latest words, from its card.
  answer_redo: "/rfps/[rfp_id]/drafting/changes",
  answer_write: "/rfps/[rfp_id]/drafting",
  answer_choose_option: "/rfps/[rfp_id]/drafting",
  // D-451: the spreadsheet's X marks, on the Draft row.
  sheet_mark: "/rfps/[rfp_id]/drafting",
  sheet_mark_clear: "/rfps/[rfp_id]/drafting",
  sheet_cost: "/rfps/[rfp_id]/drafting",
  // D-593 PR C: Signet's suggested mark, under the mark on the Draft row.
  sheet_mark_use_suggested: "/rfps/[rfp_id]/drafting",
  sheet_mark_suggest: "/rfps/[rfp_id]/drafting",
  sheet_marks_suggest: "/rfps/[rfp_id]/drafting",
  // D-563: the row's other cells in the buyer's spreadsheet, under the answer on the Draft row.
  answer_field_set: "/rfps/[rfp_id]/drafting",
  answer_field_off: "/rfps/[rfp_id]/drafting",
  answer_field_off_undo: "/rfps/[rfp_id]/drafting",
  // D-204: comments are a person's own words, written and settled in the Document's margin.
  comment_add: "/rfps/[rfp_id]/drafting/document",
  comment_reply: "/rfps/[rfp_id]/drafting/document",
  comment_edit: "/rfps/[rfp_id]/drafting/document",
  comment_resolve: "/rfps/[rfp_id]/drafting/document",
  comment_reopen: "/rfps/[rfp_id]/drafting/document",
  comment_withdraw: "/rfps/[rfp_id]/drafting/document",
  sme_question_send: "/rfps/[rfp_id]/review",
  sme_questions_send_to_expert: "/rfps/[rfp_id]/review",
  sme_question_expert_set: "/rfps/[rfp_id]/review",
  sme_answer_record: "/rfps/[rfp_id]/review",
  // D-337b2: a file an expert emailed, from a file attached in Ask.
  sme_file_add: "/rfps/[rfp_id]/review",
  sme_statements_set: "/rfps/[rfp_id]/review",
  buyer_questions_mark_sent: "/rfps/[rfp_id]/qa",
  buyer_answer_record: "/rfps/[rfp_id]/qa",
  addendum_answer_record: "/rfps/[rfp_id]/qa",
  // An RFP's header and Today.
  rfp_save_details: "/rfps/[rfp_id]",
  rfp_close: "/rfps/[rfp_id]",
  rfp_reopen: "/rfps/[rfp_id]",
  rfp_settle_past_deadline: "/rfps/[rfp_id]",
  recheck_packet_make: "/today",
  // Slice C: the Triage attestation, a stage's checks, and the bid decision (rule 12).
  package_attest: "/rfps/[rfp_id]/package",
  stage_checks_confirm: "/rfps/[rfp_id]/submission",
  bid_decision_record: "/rfps/[rfp_id]/decision",
  bid_decision_revise: "/rfps/[rfp_id]/decision",
  pre_decision_authorize: "/rfps/[rfp_id]/decision",
  intake_review: "/intake/[intake_event_id]",
  intake_route_link_again: "/intake/[intake_event_id]",
  // A super admin's, so Who does it names the page for a writer.
  person_add: "/people",
  // D-218: a person's résumé or bio, from a file attached in Ask; People's dialog has its own picker.
  person_add_file: "/people",
  area_create: "/people",
  area_set_cover: "/people",
  area_rename: "/people",
  area_remove: "/people",
  department_create: "/people",
  department_rename: "/people",
  department_archive: "/people",
  department_member_add: "/people",
  department_member_remove: "/people",
  // D-409: sent from a gate's Requirements; moved, re-dated, taken back and reminded about on the department's page.
  department_send: "/rfps/[rfp_id]/requirements",
  department_ask_move: "/people/departments/[department_id]",
  department_ask_due: "/people/departments/[department_id]",
  department_ask_take_back: "/people/departments/[department_id]",
  department_reminder_copy: "/people/departments/[department_id]",
  // D-273: a person's expert link, from their dialog on People.
  expert_page_new: "/people",
  expert_page_stop: "/people",
  // Slice C, Submit: Final QA's sign-off, an instruction's place, "no forms required", the outcome, and a field's value.
  final_qa_sign_off: "/rfps/[rfp_id]/review/final-qa",
  instruction_confirm: "/rfps/[rfp_id]/submission",
  submission_no_artifacts: "/rfps/[rfp_id]/submission",
  outcome_record: "/rfps/[rfp_id]/submission/debrief",
  outcome_resolve_mismatch: "/rfps/[rfp_id]/submission/debrief",
  extracted_field_confirm: "/rfps/[rfp_id]/extraction",
  extracted_field_not_stated: "/rfps/[rfp_id]/extraction",
  // Slice B: trust decisions on To review, the Library's other confirm and line acts on the Library.
  library_entry_decide_trust: "/content/review",
  // Only the entry's own page offers saving and approving in one step.
  library_entry_edit_approve: "/content/[id]",
  library_review_record: "/content/review",
  library_bulk_decide_trust: "/content",
  library_add_approved_proposal: "/content",
  library_entry_replace: "/content",
  library_pair_resolve: "/content",
  library_entry_review_link: "/content",
  library_review_packet_send: "/content",
  library_change_decide: "/content",
  library_bulk_undo: "/content",
  // D-566: a From RFPs decision's Undo is a line on From RFPs.
  library_inbox_undo: "/content/inbox",
  // D-639: a press of Add a document taken back, from its line on the Library.
  library_document_batch_undo: "/content",
};

/**
 * Each of those pages by the name the app gives it (Ask's view of the page says the same: a test
 * holds them together), so a request names the page it opens. Kept here, not read from Ask's views,
 * so nothing under lib/actions or lib/agent imports Ask's manual.
 */
const PAGE_NAME: Record<string, string> = {
  "/rfps/[rfp_id]/plan": "Plan & assign",
  "/rfps/[rfp_id]/submission": "Checklist",
  "/rfps/[rfp_id]/drafting/matrix": "Compliance matrix",
  "/rfps/[rfp_id]/decision/summary": "Go/no-go summary",
  "/rfps/[rfp_id]/review": "Expert questions",
  "/rfps/[rfp_id]/requirements": "Requirements",
  "/rfps/[rfp_id]/drafting": "Answers",
  "/rfps/[rfp_id]/drafting/changes": "Proposed changes",
  "/rfps/[rfp_id]/drafting/library": "Library used",
  "/rfps/[rfp_id]/drafting/document": "Document",
  "/content/facts": "Facts",
  "/rfps/[rfp_id]/qa": "Q&A",
  "/rfps/[rfp_id]": "The RFP",
  "/today": "Today",
  "/rfps/[rfp_id]/package": "Files and checks",
  "/rfps/[rfp_id]/decision": "Decision",
  "/intake/[intake_event_id]": "Intake item",
  "/people": "People",
  "/people/departments/[department_id]": "Department",
  "/rfps/[rfp_id]/review/final-qa": "Final QA",
  "/rfps/[rfp_id]/submission/debrief": "Debrief",
  "/rfps/[rfp_id]/extraction": "Fields",
  "/content": "Library",
  "/content/inbox": "From RFPs",
  "/content/review": "To review",
  "/content/[id]": "Library entry",
  "/rfps/[rfp_id]/export/changes/[import_id]": "Changes from Word",
};

/** A route's id by the input field that fills it, where the two names differ: a library entry's page is `/content/[id]`. */
const FILLED_BY: Record<string, string> = { id: "content_item_id" };

/** A page's route with its ids filled in from an act's input (and the RFP), or null when one is missing. */
export function fillRoute(route: string, ids: Readonly<Record<string, unknown>>): string | null {
  let missing = false;
  const path = route.replace(/\[([a-z_]+)\]/g, (_, key: string) => {
    const v = ids[key] ?? ids[FILLED_BY[key] ?? ""];
    if (typeof v === "string" && v) return encodeURIComponent(v);
    missing = true;
    return "";
  });
  return missing ? null : path;
}

/** The name of the page an act is taken on, or null when it has none. */
export function actPageName(name: string): string | null {
  const route = ACT_PAGE[name];
  return route ? (PAGE_NAME[route] ?? null) : null;
}

/** The page an act is taken on, for one RFP or one input; null when it has none, or names a record none is given for. */
export function actPagePath(name: string, ids: string | null | undefined | Readonly<Record<string, unknown>>): string | null {
  const route = ACT_PAGE[name];
  if (!route) return null;
  return fillRoute(route, typeof ids === "object" && ids ? ids : { rfp_id: ids });
}
