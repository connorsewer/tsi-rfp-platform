/**
 * Enums. Source of truth: the vault's enum catalog and
 * 03_Workflow/state_machine.yaml, frozen 2026-08-03. Additions are listed in
 * docs/DECISIONS.md (VETVANTAGE per adversarial).
 *
 * Each value is a readonly tuple so Drizzle (`text({ enum })`) and Zod
 * (`z.enum`) share one list. Do not add enums here without coordinator approval.
 */

export const LINE_OF_BUSINESS = [
  "ARM",
  "HCRCM",
  "CXBPO",
  "DEBTNEXT",
  "LOAN_SERVICING",
  "VETVANTAGE",
  "TSI_CANADA",
  "OTHER",
] as const;
export type LineOfBusiness = (typeof LINE_OF_BUSINESS)[number];

/**
 * D-041. The legal entity that bids, the CRM's "Entity" (Subsidiary) picklist. Kept apart
 * from the line of business, as the CRM keeps it: a TSI Canada bid is still ARM work.
 */
export const ENTITY = ["TSI", "TSI_CANADA", "DEBTNEXT", "UAS", "VETVANTAGE"] as const;
export type Entity = (typeof ENTITY)[number];

export const SOURCE_OBJECT_TYPE = [
  "package_item",
  "portal_capture",
  "email",
  "zoho_record",
  "content_item",
  "sme_question",
  "transcript",
  "writer_word",
  "other",
] as const;
export const LOCATOR_TYPE = [
  "page",
  "section",
  "paragraph",
  "table",
  "row",
  "cell",
  "portal_tab",
  "portal_field",
  "screenshot_region",
  "email",
  "record_field",
  "line_range",
  "whole_document",
] as const;
/** Parsing step 1: what a passage looks like on the page, read by code. Not what it asks; classifying is a later step. */
export const PASSAGE_SHAPE = ["heading", "list_item", "paragraph", "table_row", "furniture"] as const;
/** How a file's passage read ended: cut, failed (the reader stopped; the file's page text is unaffected), or a type no passage reader takes. */
export const PASSAGE_READ_STATUS = ["read", "failed", "unsupported"] as const;

export const INTAKE_SOURCE_CHANNEL = [
  "shared_mailbox",
  "direct_employee_email",
  "portal_notification",
  "sales_forward",
  "executive_forward",
  "aggregator_email",
  "client_or_prospect_direct",
  "manual_upload",
  "other",
] as const;
export const INTAKE_CLASSIFICATION = [
  "unclassified",
  "obvious_non_fit",
  "potential_fit",
  "needs_registration",
  "needs_package_download",
  "needs_owner_review",
  "duplicate_candidate",
  "unclear",
] as const;
export const INTAKE_RECOMMENDED_ACTION = [
  "close",
  "route",
  "park",
  "download_package",
  "request_information",
  "create_rfp_record",
  "urgent_review",
] as const;
export const INTAKE_REVIEW_OUTCOME = [
  "deleted_untracked",
  "passed_before_zoho",
  "routed",
  "parked",
  "converted_to_rfp_opportunity",
  /** I-02: an addendum or Q&A for an RFP already on file; its files join that package. */
  "added_to_rfp",
  "pending",
] as const;
export const INTAKE_STATE = [
  "received",
  "classified",
  "routed",
  "package_acquisition",
  "parked",
  "closed_pre_zoho",
  "converted_to_rfp",
  "added_to_rfp",
] as const;

export const ACCOUNT_TYPE = ["unknown", "new_logo", "existing_client", "renewal", "expansion", "mixed"] as const;
export const PACKAGE_COMPLETENESS_STATE = [
  "not_started",
  "incomplete_unknown",
  "incomplete_known",
  "blocked_access",
  "complete_attested",
] as const;
export const STRATEGIC_VALUE = ["unknown", "low", "moderate", "high", "critical"] as const;
/**
 * D-041: the CRM's RFP Type picklist, kept on the RFP for the CRM export. D-583: and CSP (competitive sealed
 * proposal), which the CRM's picklist does not have, so the CRM record says Other (`crm/create.ts`).
 */
export const RFX_TYPE = ["rfp", "rfi", "rfq", "ifb", "itb", "itn", "csp", "sources_sought", "other"] as const;
export type RfxType = (typeof RFX_TYPE)[number];
/** Each type's short label, the CRM's own words in its picklist's order; CSP, which the CRM lacks, after RFP (the CRM gets `crmRfxWord`). */
export const RFX_TYPE_CRM: Record<RfxType, string> = { ifb: "IFB", itb: "ITB", itn: "ITN", rfi: "RFI", rfp: "RFP", csp: "CSP", rfq: "RFQ", sources_sought: "Sources Sought", other: "Other" };
/** D-515. How fully a first draft answers: Standard is short and direct, Full answers every part in depth. */
export const DRAFTING_SPEED = ["standard", "full"] as const;
export type DraftingSpeed = (typeof DRAFTING_SPEED)[number];
export const COMPLEXITY = ["unknown", "low", "moderate", "high", "exceptional"] as const;
export const SUPPORT_TIER = ["white_glove", "standard", "automated"] as const;
export const RFP_LIFECYCLE_STATE = [
  "package_acquisition",
  "package_ready",
  "analysis_in_progress",
  "decision_package_ready",
  "decision_pending",
  "work_started_decision_pending",
  "no_pursue_closed",
  "pursue_approved",
  "tier_assigned",
  "kickoff_pending",
  "planning",
  "drafting",
  "owner_review",
  "domain_review",
  "final_qa",
  "submission_ready",
  "submitted",
  "awaiting_outcome",
  "won_closed",
  "lost_closed",
  "cancelled_closed",
  "withdrawn_closed",
] as const;
export type RfpLifecycleState = (typeof RFP_LIFECYCLE_STATE)[number];
export const DECISION_STATE = [
  "not_started",
  "owner_review_needed",
  "diligence_in_progress",
  "parked_pending_information",
  "work_started_decision_pending",
  "pursue",
  "conditional_pursue",
  "no_pursue",
] as const;
export const SUBMISSION_STATE = [
  "not_started",
  "preparing",
  "authorized",
  "submitted_unconfirmed",
  "confirmed",
  "failed_or_rejected",
] as const;

export const PACKAGE_SOURCE_TYPE = [
  "email_attachment",
  "portal_download",
  "portal_capture",
  "manual_upload",
  "addendum",
  "external_link",
] as const;
export const VERSION_STATUS = ["current", "superseded", "addendum", "reference", "unknown"] as const;
export const CAPTURE_COMPLETENESS = ["full", "partial", "screenshot_only", "inaccessible"] as const;

export const EXTRACTED_FIELD_STATUS = [
  "found",
  "ambiguous",
  "conflicting",
  "missing",
  "not_applicable",
  "human_confirmed",
] as const;

export const MANDATORY_LEVEL = ["mandatory", "scored", "requested", "informational", "unknown"] as const;
export const RESPONSE_TYPE = [
  "narrative",
  "yes_no",
  "checkbox",
  "file_upload",
  "form",
  "pricing",
  "attachment",
  "portal_text",
  "physical_delivery",
] as const;
/** D-243: where a question's answer goes, set on a heading for its section or on one question. A File upload question takes a file instead, whatever its section says. */
export const ANSWER_DESTINATION = ["word", "spreadsheet", "spreadsheet_via_word", "buyer_form", "portal"] as const;
export type AnswerDestination = (typeof ANSWER_DESTINATION)[number];
/**
 * D-261: how an RFP heading prints in the Word response: in the table of contents (Word's Heading 1-3),
 * inside the response only (TSI Heading 1-3, which the templates' table of contents leaves out), or not at all.
 */
export const HEADING_PRINT = ["contents", "inside", "hidden"] as const;
/** D-298. The compliance matrix's Comply column: TSI complies, or complies with an exception its notes say. Never a bare No. */
export const MATRIX_COMPLY = ["yes", "exception"] as const;
/** D-451. The X a person chose for a row of the buyer's spreadsheet: one of its three columns. */
export const SHEET_MARK = ["partial", "fully", "no"] as const;
export type HeadingPrint = (typeof HEADING_PRINT)[number];
/** D-250: where an exhibit goes out: an appendix of our Word response, or a file we upload to the buyer separately. */
export const EXHIBIT_PLACE = ["appendix", "upload"] as const;
export type ExhibitPlace = (typeof EXHIBIT_PLACE)[number];
export const REQUIREMENT_STATUS = [
  "unreviewed",
  "confirmed",
  "assigned",
  "drafted",
  "reviewed",
  "complete",
  "not_applicable",
] as const;

export const GATE_SYSTEM_CLASSIFICATION = [
  "pass_candidate",
  "conditional_candidate",
  "unresolved",
  "likely_fail_candidate",
] as const;
export const GATE_FINAL_DISPOSITION = [
  "pass",
  "exception_approved",
  "equivalent_control_accepted",
  "unresolved",
  "fail",
  "not_a_gate",
] as const;

export const PURSUIT_DECISION = [
  "pursue",
  "no_pursue",
  "conditional_pursue",
  "needs_diligence",
  "park_pending_information",
] as const;
export const DECISION_SOURCE = [
  "standard_owner_decision",
  "owner_pre_decided",
  "executive_override",
  "committee_decision",
] as const;
export const PRE_DECISION_AUTH_STATUS = ["active", "expired", "decision_reached", "cancelled"] as const;
export const ATTRACTIVENESS_LEVEL = ["low", "moderate", "high", "critical", "unknown"] as const;
export const FEASIBILITY_LEVEL = [
  "feasible",
  "feasible_with_conditions",
  "at_risk",
  "not_feasible",
  "unknown",
] as const;

export const MILESTONE_STATUS = [
  "not_started",
  "at_risk",
  "in_progress",
  "complete",
  "waived",
  "missed",
  "cancelled",
] as const;
export const TASK_STATUS = ["not_started", "in_progress", "blocked", "at_risk", "complete", "cancelled"] as const;
export const ESCALATION_STATUS = ["none", "warning", "escalated", "resolved"] as const;

export const ACTOR_TYPE = ["user", "system", "integration"] as const;
/**
 * How an act arrived: a page's button, Ask, an Ask task or routine, or an outside
 * agent. Stored in an event's metadata and on `ai_runs`, never read from an id's prefix.
 */
export const VIA = ["button", "ask", "task", "routine", "mcp"] as const;
/** D-204: where a comment was written: in the app, in a Word copy that came back, on an expert's review link, or by Ask on a person's card. */
export const COMMENT_VIA = ["app", "word", "review_link", "ask"] as const;
/** D-204: a thread is open until a person resolves it; only its root carries the state. */
export const COMMENT_STATE = ["open", "resolved"] as const;
export type Via = (typeof VIA)[number];
/** Where an Ask conversation is filed: under one RFP, Across RFPs, or the Library. */
export const ASK_SCOPE = ["rfp", "across", "library"] as const;
/**
 * How an Ask turn ended, or `running` while it runs. `interrupted` is a turn
 * whose process went away mid-step (an update): it shows what finished, and Continue starts a new turn.
 */
export const ASK_TURN_STATUS = ["running", "done", "paused", "stopped", "interrupted", "needs_you", "over_allowance", "failed"] as const;
/** Whose words a saved part is: the person's message, or Ask's answer. */
export const ASK_ROLE = ["user", "assistant"] as const;
/** What a super admin decides about a turn a person flagged as wrong: a real miss to make a test of, or an answer that was fine. */
export const ASK_FLAG_LABEL = ["miss", "fine"] as const;
/** D-239. What a person's feedback note is: something broken, or something they want. */
export const FEEDBACK_KIND = ["bug", "idea"] as const;
/** D-239. Where a feedback note stands, set by whoever answers it (a super admin or their agent key). */
export const FEEDBACK_STATUS = ["received", "working", "question", "fixed", "wont_do"] as const;
export const DOMAIN_OWNER_ROLE = ["primary", "backup", "approver", "contributor"] as const;

export const CONTENT_TYPE = [
  "atomic_answer",
  "fact",
  "narrative",
  "policy_or_control",
  "attachment",
  "past_response_example",
  "source_document",
] as const;
export const TRUST_STATUS = [
  "imported_unreviewed",
  "review_needed",
  "approved_trusted",
  "approved_with_conditions",
  "reference_only",
  "opportunity_specific",
  "stale",
  "superseded",
  "archived",
  "rejected",
] as const;
export const REVIEW_CADENCE = [
  "per_use",
  "monthly",
  "quarterly",
  "semiannual",
  "annual",
  "biennial",
  /** D-576: not rechecked by date (it does not change); unlike "none", which keeps the policy's cadence. */
  "never",
  "event_driven",
  "none",
] as const;

export const RESPONSE_ITEM_STATUS = [
  "not_started",
  "drafted",
  "needs_source",
  "needs_domain_review",
  "owner_review",
  "approved",
  "final",
] as const;
/** Provenance claim support classes (vault 05_AI/02). */
export const SUPPORT_CLASS = [
  "direct_source",
  "normalized_source",
  "approved_internal",
  "owner_provided",
  "historical_example",
  "inference",
  "unsupported",
  /** D-595: how TSI applies its practice to this buyer's requirement. Written by the drafter with no source, by design. */
  "application",
] as const;

// expert questions (not in the vault; demo addition, see DECISIONS.md)
/** D-018 review links: what a link opens, where it stands, and the six reviewer actions (vault UX-REV-001). */
export const REVIEW_TARGET_TYPE = ["response_item", "content_item"] as const;
/** A review link can also carry a drafted expert question; the expert answers it in their own words. */
export const REVIEW_LINK_TARGET_TYPE = [...REVIEW_TARGET_TYPE, "sme_question", "intake_event", "go_no_go_summary"] as const;
/** Where a library text version came from (content_item_versions.via). */
/** How a library version's words arrived. `ask`: pressed on Ask's always-human card, the version naming the card. */
export const CONTENT_VERSION_VIA = ["import", "app", "review_link", "document_import", "ask"] as const;
/** D-505: what kind of copy came back to Signet. */
export const DOCUMENT_IMPORT_KIND = ["word", "excel"] as const;
/** A change read from an uploaded document waits for a person to accept or reject it. */
export const DOCUMENT_CHANGE_DECISION = ["pending", "accepted", "rejected"] as const;
/** D-178. Where a proposed change came from: a Word copy back, the RFP's drafting notes, the consistency pass, or chat. D-423: `best_guess`, a best guess for the parts the library does not cover. D-505: `excel`, an Excel working copy back. */
export const PROPOSED_CHANGE_SOURCE = ["word", "notes", "consistency", "chat", "writer", "best_guess", "excel"] as const;
/** What a proposed change changes: an answer's or entry's words, or an act a person presses (a typed change). */
/**
 * Writer view W2: where a fact holds a value other than the registry's. An RFP's value outranks all others.
 * D-547: `entity` is a value for one TSI company other than TSI (TSI Canada, DebtNext, VetVantage), with the
 * company as `scope_id`; it outranks the registry on that company's bids and entries. A line of business's
 * value counts on TSI's own bids. The registry value is TSI's.
 */
export const FACT_VALUE_SCOPE = ["rfp", "line_of_business", "entity"] as const;
/** D-553. Where TSI stands on a standard: one fact per certification. */
export const CERTIFICATION_STATUS = ["held", "aligned", "not_held"] as const;
export const FACT_REQUEST_STATUS = ["open", "applied", "dismissed"] as const;
/** D-513. Where a new-fact request came from when it is not a gate proposal: `question`, a fact read in TSI's sent bids, asked of the department that keeps it. Null on every other request. */
export const FACT_REQUEST_ORIGIN = ["question"] as const;
/** D-277: `proposal_field`, a line of the branded proposal a person writes on Draft › Proposal (the summary, the letter's clauses). */
export const PROPOSED_CHANGE_TARGET = [...REVIEW_TARGET_TYPE, "action", "proposal_field"] as const;
export const REVIEW_REQUEST_STATUS = ["open", "completed", "revoked", "expired"] as const;
export const REVIEWER_ACTION = [
  "approve_accurate",
  "approve_with_conditions",
  "edit_and_approve",
  "return_for_clarification",
  "mark_unsupported",
  "ask_other_domain",
] as const;
/** D-176: what the person a routed intake item went to says through its link. */
export const ROUTE_ANSWER = ["pursue", "pass", "not_mine"] as const;
/** What a recorded review link holds: a reviewer's action, or a routed person's answer. */
export const REVIEW_LINK_RESULT = [...REVIEWER_ACTION, ...ROUTE_ANSWER] as const;

export const SME_QUESTION_STATUS = [
  "draft",
  "pending_dispatch_approval",
  "approved_for_dispatch",
  "awaiting_response",
  "answered",
  "overdue",
  "withdrawn",
] as const;

/** D-271: what an expert asked about a gate says: TSI meets it, or can't as written. */
/** D-455: "not_ours" says the gate is someone else's; it never passes a gate and leaves the sign-off. */
export const SME_VERDICT = ["meets", "cannot", "not_ours"] as const;

/** D-337: who put a file in for Signet to read against expert questions: the expert on their link, or a writer with a file the expert emailed. */
/** What a send to an expert asks (D-270, D-271, D-412); the rules of each are in src/lib/review/ask-kinds.ts. */
export const EXPERT_ASK_KIND = ["answer_and_confirm", "confirm_only", "complete_form"] as const;
export const EXPERT_FILE_VIA = ["expert_link", "writer"] as const;
/** D-337: a reading of an expert's file. A failed one names why in `failure`. D-337b1: `kept` is a file sent with a gate verdict, kept and never read. D-337b2: `removed` is a writer's file taken out of the reading; an answer recorded with it keeps it. */
export const EXPERT_FILE_READ_STATUS = ["reading", "read", "failed", "kept", "removed"] as const;
/** D-337: why a reading failed, each said to the person as a sentence with a next act. */
export const EXPERT_FILE_FAILURE = ["no_text", "timed_out", "model_failed"] as const;
/** D-338: what an expert says about one short statement. */
export const EXPERT_STATEMENT_ANSWER = ["yes", "no", "change"] as const;

/** D-102. A question to the buyer: written here, sent by a person outside the app, answered in an addendum or by email. */
export const BUYER_QUESTION_STATUS = ["draft", "sent", "answered", "withdrawn"] as const;

export const SUBMISSION_METHOD = ["email", "portal", "hard_copy", "usb", "mixed"] as const;
export const SUBMISSION_AUTH_STATUS = ["authorized", "revoked", "used", "expired"] as const;
export const CONFIRMATION_TYPE = [
  "portal_screen",
  "portal_email",
  "delivery_receipt",
  "read_receipt",
  "return_acknowledgement",
  "shipping_tracking",
  "manual_attestation",
  "other",
] as const;
export const DELIVERY_STATUS = ["submitted", "accepted", "delivered", "failed", "unknown"] as const;
export const RECONCILIATION_STATUS = ["aligned", "mismatch", "pending_confirmation"] as const;
export const FINAL_OUTCOME = ["won", "lost", "withdrawn", "cancelled", "no_decision", "unknown"] as const;
/** Post-mortem mark on one answer: carry it into the next RFP as is, or rework it first. */
export const ANSWER_OUTCOME_MARK = ["reuse", "rework"] as const;
/**
 * D-150. What a required form is, as AI-TASK-033 reads it: a form the bidder fills in or signs,
 * a supporting document the bidder supplies, or a requirement that is no file at all.
 */
export const REQUIRED_FORM_KIND = ["form", "document", "requirement"] as const;
/** D-150. When it is due: in the bid, on award, or only if a condition holds. */
export const REQUIRED_FORM_TIMING = ["with_bid", "on_award", "only_if"] as const;

export const AI_PROVIDER = ["anthropic", "openai", "azure", "google"] as const;
export type AiProvider = (typeof AI_PROVIDER)[number];
export const MODEL_TIER = ["fast", "reasoning"] as const;
export type ModelTier = (typeof MODEL_TIER)[number];
export const JUDGE_ADAPTER = ["typesafe", "llm-fallback"] as const;
export const NUMBER_CHECK_VERDICT = ["green", "amber", "red"] as const;
export const JOB_STATUS = ["queued", "running", "succeeded", "failed", "cancelled"] as const;

/** Workflow event types in use. The column is free text; new modules add here first. */
export const WORKFLOW_EVENT_TYPES = [
  "rfp.created", "intake_event.created", "intake_event.classified", "intake_event.reviewed", "intake_event.converted", "intake_event.added_to_rfp",
  "package_item.captured", "package_item.removed", "package_item.restored", "package_item.superseded", "package_item.addendum_checked", "package_item.addendum_requirements_read", "package_item.addendum_answers_read", "package_item.text_extracted", "package_item.scan_read", "package.inventory_recorded",
  "portal_checklist.attested", "package.completeness_changed", "package.missing_handled", "package.missing_reopened",
  "extraction.run_started", "extraction.field_recorded", "extraction.field_confirmed", "extraction.requirements_recorded",
  "requirement_gate.disposition_recorded", "requirement_gate.added", "requirement_gate.removed", "requirement_gate.category_changed", "requirement_gate.choices_set", "requirement_gate.group_set", "requirement.destination_set", "requirement.heading_print_set", "requirement.question_print_set", "requirement.owner_assigned", "requirement.expert_set", "requirement.checked", "requirement.compliance_confirmed", "requirement.compliance_reopened", "requirement.compliance_suggested", "requirement.matrix_link_confirmed", "requirement.matrix_link_removed", "outline.changed", "outline.read", "requirement.matrix_print_set", "requirement.matrix_comply_set", "requirement.sheet_mark_set", "requirement.sheet_cost_set", "requirement.options_chosen_set", "rfp.matrix_switched", "matrix_note.drafted", "matrix_note.edited", "matrix_note.approved", "required_artifact.provided", "required_artifact.cleared", "required_artifact.placed", "required_artifact.none_confirmed",
  "requirement.added", "requirement.edited", "requirement.removed", "requirement.moved", "requirement.text_confirmed", "requirements.reread", "requirements.ligatures_fixed", "requirements.reordered", "requirements.lost_letters_filled", "requirements.confirmed", "requirements.places_read", "requirement.reworded_unlinked", "required_artifact.added", "required_artifact.removed", "required_artifact.sorted", "required_artifact.kind_changed", "required_artifact.edited", "required_artifact.unmerged", "exhibit.place_set", "package_item.corrected",
  "decision_package.generated", "bid_decision.recorded", "bid_decision.revised", "predecision_work.authorized", "support_tier.assigned", "support_tier.overridden", "support_tier.withdrawn", "decision.team_note_added", "decision.team_note_withdrawn",
  "project_plan.generated", "plan.confirmed", "plan.unconfirmed", "milestone.status_changed", "kickoff.waived", "kickoff.answers_recorded", "kickoff.questions_changed", "task.owner_assigned", "task.status_changed",
  "task.added", "task.renamed", "task.due_changed", "task.removed", "milestone.renamed", "milestone.date_changed",
  "retrieval.snapshot_created", "response_item.drafted", "response_item.written", "response_item.governance_checked", "response_item.edited", "response_item.approved", "response_item.sent_back", "response_item.draft_declined", "response_item.renumbered", "response_item.draft_withdrawn", "response_item.draft_put_back", "writer_word.taken_back", "writer_word.put_back",
  "section.marked_ready", "section.reopened",
  "comment.added", "comment.replied", "comment.edited", "comment.resolved", "comment.reopened", "comment.withdrawn",
  "final_qa.started", "final_qa.signed_off", "final_qa.read",
  "sme_question.drafted", "sme_question.dispatch_approved", "sme_question.answered", "sme_question.verdict_recorded", "sme_question.overdue", "sme_question.due_changed", "sme_question.expert_changed", "sme_question.words_changed", "sme_question.withdrawn", "sme_question.put_back", "sme_question.file_added", "sme_question.file_read", "sme_question.file_removed", "sme_question.statements_set", "sme_question.statements_answered",
  "buyer_question.drafted", "buyer_question.edited", "buyer_question.sent", "buyer_question.answered", "buyer_question.withdrawn", "buyer_question.suggested", "buyer_question.suggestion_dropped", "buyer_question.addendum_answer_dropped",
  "person.away_set", "domain_owner.named",
  "person.added", "person.updated", "person.left", "person.rejoined", "person.erased", "domain_owner.changed", "subject_area.renamed", "subject_area.removed",
  "department.created", "department.renamed", "department.archived", "department.member_added", "department.member_removed",
  "department.asked", "department.ask_moved", "department.ask_due_changed", "department.ask_taken_back", "department.ask_reopened", "department.reminder_copied",
  "review_request.created", "review_request.revoked", "review_request.recorded", "expert_desk.created", "expert_desk.replaced", "expert_page.created", "expert_page.replaced", "expert_page.stopped", "expert_page.link_copied", "expert.reminder_copied", "expert_document.sent", "expert_document.finished", "expert_document.closed",
  "export.docx_created", "export.word_downloaded", "export.xlsx_filled", "export.xlsx_working_copy", "export.zoho_csv_created", "export.gates_exported",
  "proposal.settings_saved", "proposal.downloaded", "response.format_set", "proposal.asks_read", "proposal.asks_checked", "proposal.ask_marked",
  "go_no_go.summary_made", "go_no_go.summary_exported", "crm.note_added",
  "content.import_completed", "content.trust_status_changed", "content.owner_assigned", "content.writer_assigned", "content.created", "content.edited", "content.candidate_dismissed", "content.candidate_reopened", "content.candidate_replaced", "content.candidate_offered", "content.rechecked",
  "content.retagged", "content.review_date_set", "content.review_cadence_set", "content.restricted_set", "content.one_client_set", "content.document_details_set", "content.deleted", "content.shipped_imported", "content.shipped_rematched", "content.shipped_rematch_reverted", "library.coverage_read", "library.facts_changed", "library.swept", "library.ai_reader_switched", "library.sent_bid_skipped", "library.sent_bid_put_back",
  "fact.added", "fact.deleted", "fact.restored", "fact.value_changed", "fact.details_set", "fact.source_set", "fact.confirmed", "fact.owner_set", "fact.writer_set", "fact.proposal_dismissed", "fact.value_kept", "fact.company_value_set", "fact.update_requested", "fact.request_decided", "fact.request_reopened", "fact.question_loaded", "fact.new_proposed", "fact.new_withdrawn", "fact.section_added", "fact.section_renamed", "fact.section_reordered", "fact.section_removed", "fact.facts_placed",
  "document_import.uploaded", "document_import.change_accepted", "document_import.change_rejected",
  "proposed_change.proposed", "proposed_change.accepted", "proposed_change.rejected", "proposed_change.put_back", "drafting.notes_saved", "drafting.speed_set", "drafting.stopped",
  "submission.authorized", "submission.receipt_recorded", "submission.receipt_withdrawn", "submission.receipt_restored", "submission.reminder_marked", "outcome.recorded",
  "outcome.debrief_recorded", "outcome.debrief_edited", "response_item.outcome_marked", "outcome.notes_read",
  "ai_run.completed", "rfp.state_changed", "rfp.owner_assigned", "rfp.details_edited", "rfp.next_step_set", "rfp.deleted", "rfp.exported",
  "agent_key.created", "agent_key.revoked", "agent_key.changed", "agent_request.created", "agent_request.decided",
  "agent_hook.set", "agent_hook.removed", "agent_routine.set", "agent_routine.removed",
  "zoho.rfps_imported", "crm.fields_written", "crm.record_linked", "crm.record_created", "crm.match_suggested", "crm.match_decided", "portal_watch.ran",
  "crm.write_switched", "crm.owned_writes_switched", "crm.future_held", "crm.write_refused", "crm.deleted_released",
  "account.invited", "account.activated", "account.role_changed", "account.turned_off", "account.signed_out_everywhere",
  "policy.approved", "policy.changed", "policy.reset",
  "email.sent", "email.failed", "email.setting_changed",
  "settings.models_changed", "settings.team_zone_changed", "account.signed_in", "account.sign_in_failed", "backup.ran", "backup.checked", "account.locked",
  "activity.exported",
  "account.password_changed",
  "account.unlocked",
  "retention.purged",
  "prompt.read",
  "ask.conversation_shared", "ask.conversation_unshared",
  "insight_table.kept", "insight_table.removed",
  "ask_note.added", "ask_note.edited", "ask_note.removed",
  // D-222: the RFP's own files (exhibits) and what they answer.
  "exhibit.added", "exhibit.version_added", "exhibit.version_restored", "exhibit.tied", "exhibit.untied", "exhibit.taken_off", "exhibit.put_back",
] as const;
export type WorkflowEventType = (typeof WORKFLOW_EVENT_TYPES)[number];

/**
 * D-089, D-536. What a signed-in person may do. A writer edits RFPs, the Library and facts; a super
 * admin also changes people, roles and policy, and closes or deletes; a viewer sees everything and changes nothing.
 * SMEs need no account: they answer through review links (D-018).
 */
export const ACCOUNT_ROLE = ["super_admin", "writer", "viewer"] as const;

/** D-516. How a person sees an RFP: Lite (five tabs) or Full (the stages). Null on their People row means Full. */
export const RFP_VIEW = ["lite", "full"] as const;
export type RfpView = (typeof RFP_VIEW)[number];

/** Agent lanes (D-079). There is no lane for the always-human list. */
export const AGENT_LANE = ["read", "work", "propose", "ask"] as const;
/** What an agent may ask a person to do (D-079). The person does it; the agent never does. `act`: an act's card the person presses (D-189). */
export const AGENT_REQUEST_KIND = ["approve_answers", "pursue_decision", "tier_assignment", "promote_to_trusted", "send_review_link", "authorize_submission", "other", "act"] as const;
export const AGENT_REQUEST_STATUS = ["open", "done", "declined", "withdrawn"] as const;

/**
 * D-103. What a routine asks the agent to do, and what wakes it. A playbook is instructions the
 * agent follows with its own tools; the platform only sends the wake-up, never does the work.
 */
export const AGENT_PLAYBOOK = [
  "morning_brief",
  "triage_intake",
  "start_drafting",
  "fold_in_reply",
  "redraft_sent_back",
  "carry_on",
  "chase_experts",
  // D-122
  "read_addendum",
  "use_buyer_answer",
  "ready_for_final_qa",
  "learn_from_outcome",
] as const;
/** Events that can wake an agent. Each maps to one or more workflow event types (src/lib/agent/routines.ts). */
export const AGENT_WAKE_EVENT = [
  "schedule",
  "rfp_arrived",
  "pursue_decided",
  "expert_replied",
  "answer_sent_back",
  "request_decided",
  "expert_overdue",
  // D-122
  "addendum_arrived",
  "buyer_answered",
  "all_approved",
  "outcome_recorded",
] as const;
/** How a wake-up is sent: a signed JSON post, or a Claude routine's API trigger. */
export const AGENT_HOOK_FORMAT = ["signed_json", "claude_routine"] as const;
export const AGENT_DELIVERY_STATUS = ["pending", "sent", "failed"] as const;

/** D-409. A department item: open until answered (D-410), taken back, or moved to another department. */
export const DEPARTMENT_ASK_STATE = ["open", "taken_back", "moved"] as const;
