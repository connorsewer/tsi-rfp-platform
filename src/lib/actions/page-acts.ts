/**
 * Where each act Ask may take is a button: every page, by route, with the acts its own buttons take, and each
 * layout's ("/**") for every page under it, such as an RFP's header. A turn starts with the acts of the page
 * the person is on, and Ask finds any other with act_find (`act-find.ts`), so the model isn't sent all of them
 * on every step. `act-pages.test.ts` holds this to the source (`scanPageActs`): a button added to a page adds
 * its act here, and an act no page takes and Ask can't find fails it. Data only, with no imports, so lib/actions
 * reads it too (a card names the page whose button takes its act, `landsOnPath`); `lib/ask/act-pages.ts` matches paths to it.
 */
export const PAGE_ACTS: Record<string, readonly string[]> = {
  "/content": ["library_bulk_set_owner", "library_bulk_set_review_date", "library_bulk_set_tags", "library_cleanup_run", "library_entry_create", "library_replace_apply", "library_review_packet_send", "library_view_archive", "library_view_assign", "library_view_save"],
  "/content/[id]": ["library_document_set_details", "library_document_set_valid_through", "library_entry_accept_suggestions", "library_entry_decide_trust", "library_entry_edit", "library_entry_edit_approve", "library_entry_keep_separate", "library_entry_replace", "library_entry_review_link", "library_entry_set_one_client", "library_entry_set_owner", "library_entry_set_recheck", "library_entry_set_restricted", "library_entry_set_tags", "library_entry_set_type", "library_entry_set_writer"],
  "/content/[id]/compare/[other]": ["library_pair_resolve"],
  "/content/facts": ["fact_adopt_proposal", "fact_confirm", "fact_delete", "fact_dismiss_proposal", "fact_request_decide", "fact_request_undo", "fact_section_add", "fact_section_place", "fact_section_remove", "fact_section_rename", "fact_section_reorder", "fact_set_owner", "fact_value_remove", "fact_wording_apply", "fact_wording_undo"],
  "/content/inbox": ["library_carry_confirm", "library_carry_undo", "library_compare_edits", "library_entry_set_owner", "library_fact_edits_decide", "library_inbox_decide", "library_inbox_decide_many", "library_inbox_read", "library_repeated_edit_decide", "library_sent_bid_skip"],
  "/content/owners": ["library_owners_accept_every_suggestion", "library_owners_accept_suggestions"],
  "/content/review": ["library_entry_edit", "library_entry_review_link", "library_review_record"],
  "/content/search": ["library_entry_create"],
  "/intake": ["intake_check_mailbox", "intake_classify_waiting", "intake_create"],
  "/intake/[intake_event_id]": ["intake_add_to_rfp", "intake_classify", "intake_convert", "intake_review", "intake_route_link_again"],
  "/people/departments/[department_id]": ["department_ask_due", "department_ask_move", "department_ask_take_back", "department_reminder_copy"],
  "/people": ["area_create", "area_remove", "area_rename", "area_set_cover", "department_archive", "department_create", "department_member_add", "department_member_remove", "department_rename", "expert_page_new", "expert_page_stop", "person_set_away"],
  "/people/[person_id]/expert-page": ["expert_page_new", "expert_page_stop"],
  "/rfps": ["person_add", "rfp_assign_owner", "rfp_create", "rfp_set_next_step"],
  "/rfps/[rfp_id]/**": ["chain_step_dismiss", "chain_step_retry", "crm_create_record", "crm_match_decide", "person_add", "rfp_assign_owner", "rfp_close", "rfp_reopen", "rfp_save_details"],
  "/rfps/[rfp_id]/exhibits": ["exhibit_add_from_library", "exhibit_put_back", "exhibit_take_off", "exhibit_tie", "exhibit_untie", "exhibit_use_version"],
  "/rfps/[rfp_id]/decision": ["bid_decision_record", "bid_decision_revise", "decision_note_add", "decision_package_run", "plan_set_tier", "pre_decision_authorize", "tier_recommend"],
  "/rfps/[rfp_id]/decision/summary": ["go_no_go_link", "go_no_go_make", "go_no_go_note", "go_no_go_unlink"],
  "/rfps/[rfp_id]/drafting": ["answer_approve", "answer_approve_clean", "answer_approve_without_expert", "answer_best_guess", "answer_choose_option", "answer_copy_same", "answer_draft", "answer_field_off", "answer_field_set", "answer_figure_insert", "answer_figure_move", "answer_figure_remove", "answer_restore", "answer_restore_version", "answer_reuse_last_time", "answer_run_checks", "answer_send_back", "buyer_question_add", "comment_add", "comment_edit", "comment_reopen", "comment_reply", "comment_resolve", "comment_withdraw", "draft_all", "draft_all_stop", "drafting_check_consistency", "drafting_notes_apply", "drafting_notes_save", "drafting_speed_set", "exhibit_add_from_library", "exhibit_put_back", "exhibit_take_off", "exhibit_tie", "exhibit_untie", "exhibit_use_version", "fact_change_value", "fact_confirm", "fact_delete", "fact_section_add", "fact_section_place", "fact_section_remove", "fact_section_rename", "fact_section_reorder", "fact_set_details", "fact_set_owner", "fact_set_writer", "library_inbox_decide", "owner_assign", "person_set_away", "put_back_first_drafts", "redraft_untouched_answers", "requirement_question_print_set", "requirement_unlink_same", "review_link_create", "sheet_mark", "sheet_mark_suggest", "sme_question_draft", "sme_question_send", "take_back_first_drafts", "undo_redraft", "writer_word_set_standing"],
  "/rfps/[rfp_id]/drafting/changes": ["answer_redo", "change_accept_approve", "fact_place_change", "library_place_change"],
  "/rfps/[rfp_id]/drafting/matrix": ["matrix_comply", "matrix_link", "matrix_note_edit", "matrix_notes_draft", "matrix_print", "matrix_switch", "matrix_unlink"],
  "/rfps/[rfp_id]/drafting/document": ["answer_approve", "answer_approve_clean", "answer_approve_without_expert", "answer_best_guess", "answer_draft", "answer_figure_insert", "answer_figure_move", "answer_figure_remove", "answer_redo", "answer_restore", "answer_restore_version", "answer_run_checks", "answer_send_back", "change_accept_approve", "comment_add", "comment_edit", "comment_reopen", "comment_reply", "comment_resolve", "comment_withdraw", "draft_all", "exhibit_add_from_library", "exhibit_put_back", "exhibit_take_off", "exhibit_tie", "exhibit_untie", "exhibit_use_version", "fact_change_value", "fact_confirm", "fact_delete", "fact_place_change", "fact_section_add", "fact_section_place", "fact_section_remove", "fact_section_rename", "fact_section_reorder", "fact_set_details", "fact_set_owner", "fact_set_writer", "library_place_change", "placements_suggest", "requirement_question_print_set", "review_link_create", "section_mark_ready", "section_reopen", "sme_question_draft", "sme_question_send", "writer_word_set_standing"],
  "/rfps/[rfp_id]/drafting/library": ["review_link_send_entries", "review_link_send_to_owners"],
  "/rfps/[rfp_id]/drafting/proposal": ["proposal_letter_redraft", "proposal_save_choices", "proposal_summary_redraft", "rfp_save_details", "set_document_format"],
  "/rfps/[rfp_id]/drafting/registry": ["fact_adopt_proposal", "fact_dismiss_proposal", "fact_request_decide", "fact_request_undo", "fact_section_add", "fact_section_place", "fact_section_remove", "fact_section_rename", "fact_section_reorder", "fact_value_remove"],
  "/rfps/[rfp_id]/export": ["sheet_marks_suggest"],
  "/rfps/[rfp_id]/export/changes/[import_id]": ["change_accept_approve", "fact_place_change", "library_place_change", "sheet_mark"],
  "/rfps/[rfp_id]/extraction": ["extracted_field_confirm", "extracted_field_not_stated", "proposal_save_choices"],
  "/rfps/[rfp_id]/package": ["addendum_check", "package_attest", "package_file_correct", "package_file_replaces", "package_inventory", "package_missing_handle", "package_missing_reopen", "requirement_take_off_dropped", "rfp_read_again", "rfp_read_file"],
  "/rfps/[rfp_id]/plan": ["artifact_choose_file", "exhibit_place_set", "owner_assign_scope", "plan_add_task", "plan_assign_task", "plan_confirm", "plan_draw", "plan_edit_form", "plan_edit_milestone", "plan_edit_task", "plan_move_form", "plan_remove_task", "plan_save_kickoff_answers", "plan_set_kickoff_questions", "plan_set_milestone_status", "plan_set_task_status", "plan_set_tier", "plan_sort_forms", "plan_unconfirm", "plan_unmerge_form"],
  "/rfps/[rfp_id]/start": ["gate_record_suggested", "gate_record_suggested_undo", "package_file_replaces", "put_back_first_drafts", "requirement_set_kinds_each", "rfp_read_again"],
  "/rfps/[rfp_id]/qa": ["addendum_answer_drop", "addendum_answer_record", "buyer_answer_record", "buyer_question_add", "buyer_question_drop", "buyer_question_edit", "buyer_questions_mark_sent", "buyer_questions_suggest", "buyer_suggestion_drop", "buyer_suggestion_keep"],
  "/rfps/[rfp_id]/requirements": ["artifact_add", "artifact_attach_file", "artifact_attach_people", "artifact_clear", "artifact_link", "artifact_mark_provided", "artifact_remove", "department_send", "destination_set", "destination_set_rows", "destinations_confirm", "destinations_read", "expert_document_close", "expert_document_new_link", "expert_document_send", "expert_reminder_copy", "fact_propose", "form_send", "form_take_back", "gate_add", "gate_ask_experts", "gate_make_one_choice", "gate_make_one_choice_undo", "gate_record", "gate_record_suggested", "gate_record_suggested_undo", "gate_remove", "gate_set_group", "gates_export", "heading_print_set", "owner_assign_rows", "requirement_add", "requirement_add_passage", "requirement_check", "requirement_edit", "requirement_expert_set", "requirement_join", "requirement_join_next", "requirement_move", "requirement_question_print_set", "requirement_read_coverage", "requirement_remove", "requirement_restore", "requirement_set_categories", "requirement_set_kinds", "requirement_set_levels", "requirement_split", "rfp_read_again", "use_expert_copy"],
  "/rfps/[rfp_id]/review": ["answer_figure_insert", "answer_figure_move", "answer_figure_remove", "exhibit_add_from_library", "exhibit_put_back", "exhibit_take_off", "exhibit_tie", "exhibit_untie", "exhibit_use_version", "fact_change_value", "fact_confirm", "fact_delete", "fact_section_add", "fact_section_place", "fact_section_remove", "fact_section_rename", "fact_section_reorder", "fact_set_details", "fact_set_owner", "fact_set_writer", "review_link_withdraw", "sme_answer_record", "sme_question_draft", "sme_question_due_set", "sme_question_edit", "sme_question_expert_set", "sme_question_send", "sme_questions_send_to_expert", "sme_statements_set", "use_expert_copy", "writer_word_set_standing"],
  "/rfps/[rfp_id]/review/approve": ["answer_approve", "answer_approve_clean", "answer_approve_without_expert", "answer_best_guess", "answer_choose_option", "answer_copy_same", "answer_draft", "answer_field_off", "answer_field_set", "answer_figure_insert", "answer_figure_move", "answer_figure_remove", "answer_restore", "answer_restore_version", "answer_reuse_last_time", "answer_run_checks", "answer_send_back", "buyer_question_add", "comment_add", "comment_edit", "comment_reopen", "comment_reply", "comment_resolve", "comment_withdraw", "draft_all", "draft_all_stop", "drafting_check_consistency", "drafting_notes_apply", "drafting_notes_save", "drafting_speed_set", "exhibit_add_from_library", "exhibit_put_back", "exhibit_take_off", "exhibit_tie", "exhibit_untie", "exhibit_use_version", "fact_change_value", "fact_confirm", "fact_delete", "fact_section_add", "fact_section_place", "fact_section_remove", "fact_section_rename", "fact_section_reorder", "fact_set_details", "fact_set_owner", "fact_set_writer", "library_inbox_decide", "owner_assign", "person_set_away", "put_back_first_drafts", "redraft_untouched_answers", "requirement_question_print_set", "requirement_unlink_same", "review_link_create", "sheet_mark", "sheet_mark_suggest", "sme_question_draft", "sme_question_send", "take_back_first_drafts", "undo_redraft", "writer_word_set_standing"],
  "/rfps/[rfp_id]/review/final-qa": ["final_qa_sign_off", "final_qa_start", "package_set_method", "response_read_again", "stage_checks_confirm"],
  "/rfps/[rfp_id]/submission": ["instruction_confirm", "library_sent_bid_skip", "package_set_method", "placements_suggest", "rfp_settle_past_deadline", "stage_checks_confirm", "submission_no_artifacts", "submission_receipt_put_back", "submission_receipt_take_back"],
  "/rfps/[rfp_id]/submission/debrief": ["debrief_edit", "debrief_mark_answer", "debrief_read_notes", "debrief_record", "outcome_record", "outcome_resolve_mismatch"],
  "/settings": ["ask_note_add", "ask_note_edit", "ask_note_remove"],
  "/settings/crm": ["crm_record_release", "crm_sync"],
  "/settings/people": ["area_create", "area_remove", "area_rename", "area_set_cover", "department_archive", "department_create", "department_member_add", "department_member_remove", "department_rename", "expert_page_new", "expert_page_stop", "person_set_away"],
  "/settings/system": ["portal_watch_run"],
  "/today": ["answer_approve", "answer_run_checks", "answer_send_back", "bid_decision_record", "crm_match_decide", "department_reminder_copy", "directory_name_person", "expert_page_new", "expert_reminder_copy", "extracted_field_confirm", "extracted_field_not_stated", "final_qa_sign_off", "final_qa_start", "gate_record", "gate_record_suggested", "gate_record_suggested_undo", "intake_add_to_rfp", "intake_convert", "intake_review", "intake_route_link_again", "library_entry_decide_trust", "package_attest", "people_move_leaver_work", "plan_confirm", "plan_unconfirm", "recheck_packet_make", "rfp_assign_owner", "rfp_settle_past_deadline", "sme_answer_record", "sme_question_send", "use_expert_copy"],
};

/** Acts Ask takes that no page's button does, with the pages whose records they change. */
export const ASK_ONLY_PAGES: Record<string, readonly string[]> = {
  // Proposing new words for an answer is Ask's alone; the person decides them in the conversation.
  answer_revise: ["/rfps/[rfp_id]/drafting", "/rfps/[rfp_id]/drafting/document", "/rfps/[rfp_id]/review", "/rfps/[rfp_id]/review/approve"],
  // D-421: a writer's own words from their message go in on Ask's card; on a page they type them with Edit.
  answer_add_words: ["/rfps/[rfp_id]/drafting", "/rfps/[rfp_id]/drafting/document", "/rfps/[rfp_id]/review"],
  // D-567: which rows an answer covers is said in Ask for now; the Draft page's outline takes it next.
  answer_cover: ["/rfps/[rfp_id]/requirements", "/rfps/[rfp_id]/drafting/matrix"],
  answer_uncover: ["/rfps/[rfp_id]/requirements", "/rfps/[rfp_id]/drafting/matrix"],
  // D-217: a table's own button and Insights' Remove go through /api/insights/tables, which isn't a page's
  // action; ask_show's table is offered for keeping wherever it's drawn (act-find.ts' TAKES).
  insights_keep_table: ["/insights"],
  insights_remove_table: ["/insights"],
  // D-218: a file attached in Ask, placed where the page's own upload places one. A message that carries
  // files offers these on every page (act-find.ts' `actsInHistory`).
  library_add_document: ["/content"],
  library_add_proposal: ["/content", "/content/inbox"],
  library_add_approved_proposal: ["/content", "/content/inbox"],
  package_add_files: ["/rfps/[rfp_id]/package", "/rfps/[rfp_id]/start"],
  library_upload_copy: ["/content"],
  rfp_upload_edited_copy: ["/rfps/[rfp_id]/export", "/rfps/[rfp_id]/drafting/document"],
  intake_import_emails: ["/intake"],
  person_add_file: ["/people", "/settings/people"],
  // D-222: an exhibit from a file attached in Ask; the Exhibits view's own picker is the page's upload.
  exhibit_add_from_ask_file: ["/rfps/[rfp_id]/exhibits"],
  exhibit_new_version_from_ask_file: ["/rfps/[rfp_id]/exhibits"],
  // D-337b2: a file an expert emailed, from a file attached in Ask; Expert questions' own upload is the page's.
  sme_file_add: ["/rfps/[rfp_id]/review"],
  // D-239: the Feedback box posts to /api/feedback, which isn't a page's action; a note sent from Ask lands on My feedback.
  feedback_send: ["/feedback"],
};

/**
 * The first of an RFP's own pages (not its layout) whose button takes `act`, or that Ask alone takes it on, by route:
 * where a card for an act that refreshes the whole RFP says it lands (`landsOnPath`).
 */
export function rfpPageTaking(act: string): string | null {
  const rfpPage = (route: string) => route.startsWith("/rfps/[rfp_id]/") && !route.endsWith("/**");
  const button = Object.entries(PAGE_ACTS).find(([route, acts]) => rfpPage(route) && acts.includes(act));
  return button?.[0] ?? (Object.hasOwn(ASK_ONLY_PAGES, act) ? ASK_ONLY_PAGES[act].find(rfpPage) : undefined) ?? null;
}
