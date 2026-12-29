import type { WorkflowEventType } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { PLAN_REVERSERS } from "@/lib/decide/plan-undo";
import { DRAFTING_REVERSERS } from "@/lib/draft/drafting-undo";
import { EXPERT_REVERSERS } from "@/lib/write/expert-undo";
import { CHECKED_REVERSERS } from "@/lib/extract/checked";
import { PROPOSAL_REVERSERS } from "@/lib/export/proposal/proposal-undo";
import { FORMAT_REVERSERS } from "@/lib/response/format";
import { REGISTRY_REVERSERS } from "@/lib/facts/registry-undo";
import { FACT_SECTION_REVERSERS } from "@/lib/facts/sections";
import { COMPANY_VALUE_REVERSERS } from "@/lib/facts/company-value";
import { FACT_DELETE_REVERSERS } from "@/lib/facts/delete";
import { REQUIREMENT_REVERSERS } from "@/lib/extract/requirement-undo";
import { GATE_REVERSERS } from "@/lib/extract/gate-mark";
import { DESTINATION_REVERSERS } from "@/lib/extract/destinations";
import { HEADING_PRINT_REVERSERS } from "@/lib/extract/heading-print";
import { QUESTION_PRINT_REVERSERS } from "@/lib/extract/question-print";
import { MATRIX_REVERSERS } from "@/lib/export/matrix";
import { EXHIBIT_PLACE_REVERSERS } from "@/lib/exhibits/exhibit-place";
import { FORM_REVERSERS } from "@/lib/extract/form-edit";
import { REVIEW_REVERSERS } from "@/lib/review/review-undo";
import { EXPERT_DOCUMENT_REVERSERS } from "@/lib/review/expert-document-view";
import { PACKAGE_REVERSERS } from "@/lib/ingest/package-undo";
import { SENT_BID_REVERSERS } from "@/lib/library/sent-bids";
import { reverseDetailsEdited } from "@/lib/rfp/details-undo";
import { reverseNextStep } from "@/lib/rfp/next-step";
import { LIBRARY_REVERSERS } from "@/lib/library/library-undo";
import { INBOX_REVERSERS, unaddFromRfps } from "@/lib/library/inbox-undo";
import { unaddDocument } from "@/lib/library/document-undo";
import { firstTaking, type Reverser } from "@/lib/actions/reverse";
import { RECEIPT_REVERSERS } from "@/lib/export/receipt-undo";
import { withdrawDraftedQuestion } from "@/lib/review/sme";
import { BUYER_REVERSERS } from "@/lib/rfp/buyer-undo";
import { reverseOwners } from "@/lib/rfp/owner";
import { CLOSE_REVERSERS } from "@/lib/rfp/close-undo";
import { DIRECTORY_REVERSERS } from "@/lib/people/directory-undo";
import { reverseRename } from "@/lib/people/area-undo";
import { TEAM_NOTE_REVERSERS } from "@/lib/decide/team-notes";
import { PROPOSE_REVERSERS } from "@/lib/facts/propose";
import { REQUEST_REVERSERS } from "@/lib/facts/request-undo";
import { INSIGHT_REVERSERS } from "@/lib/insights/kept-undo";
import { EXHIBIT_REVERSERS } from "@/lib/exhibits/undo";
import { FINAL_QA_REVERSERS } from "@/lib/export/final-qa-start";
import { reverseSectionEvent } from "@/lib/write/sections";
import { COMMENT_REVERSERS } from "@/lib/comments/comment-undo";
import { withdrawDraft, withdrawRestored } from "@/lib/draft/draft-undo";
import { NOT_IN_NEW_VERSION_REVERSERS } from "@/lib/extract/withdrawn-questions";
import { OUTLINE_REVERSERS } from "@/lib/response/outline-ops";
import { WRITER_WORD_REVERSERS } from "@/lib/write/writer-word-actions";
import { REMOVE_FILES_REVERSERS } from "@/lib/ingest/remove-files";

/**
 * The reversers, by the event each takes back: one registry, so every way back that reverses
 * recorded events (Ask's Undo this turn, a page's Undo, Take back this run) uses the same ones and
 * holds each change to the same checks.
 */

/** Every event Undo this turn can reverse, by type: what the acts with `undo: "reversed"` write. */
export const REVERSERS: Partial<Record<WorkflowEventType, Reverser>> = {
  ...PLAN_REVERSERS,
  ...WRITER_WORD_REVERSERS,
  ...REQUIREMENT_REVERSERS,
  ...GATE_REVERSERS,
  ...DESTINATION_REVERSERS,
  ...HEADING_PRINT_REVERSERS,
  ...QUESTION_PRINT_REVERSERS,
  ...MATRIX_REVERSERS,
  // D-573: one step of changes to a response outline.
  ...OUTLINE_REVERSERS,
  ...EXHIBIT_PLACE_REVERSERS,
  ...FORM_REVERSERS,
  ...DRAFTING_REVERSERS,
  ...EXPERT_REVERSERS,
  ...CHECKED_REVERSERS,
  ...PROPOSAL_REVERSERS,
  ...FORMAT_REVERSERS,
  ...REGISTRY_REVERSERS,
  ...FACT_SECTION_REVERSERS,
  // D-547: a fact's own value for one TSI company, set or taken back.
  ...COMPANY_VALUE_REVERSERS,
  ...FACT_DELETE_REVERSERS,
  ...REVIEW_REVERSERS,
  ...BUYER_REVERSERS,
  ...PACKAGE_REVERSERS,
  ...SENT_BID_REVERSERS,
  "rfp.details_edited": reverseDetailsEdited,
  "rfp.next_step_set": reverseNextStep,
  ...LIBRARY_REVERSERS,
  // D-566: a From RFPs decision, a rejection or an add (an update is a Save above).
  ...INBOX_REVERSERS,
  // An entry's add, from From RFPs (D-566) or Add a document (D-639).
  "content.created": firstTaking(unaddFromRfps, unaddDocument),
  "section.marked_ready": reverseSectionEvent,
  "section.reopened": reverseSectionEvent,
  "response_item.drafted": withdrawDraft,
  "response_item.edited": withdrawRestored,
  "sme_question.drafted": withdrawDraftedQuestion,
  // The RFP header and the expert directory.
  "rfp.owner_assigned": reverseOwners,
  // D-568: an RFP closed or reopened by hand.
  ...CLOSE_REVERSERS,
  ...DIRECTORY_REVERSERS,
  "subject_area.renamed": reverseRename,
  // D-194: a note for the decision package.
  ...TEAM_NOTE_REVERSERS,
  ...PROPOSE_REVERSERS,
  // D-513: an answer to a fact request or question, opened again.
  ...REQUEST_REVERSERS,
  // D-211: comments Ask wrote, changed or settled as the person.
  ...COMMENT_REVERSERS,
  // D-217: a table kept on, or taken off, the person's Insights.
  ...INSIGHT_REVERSERS,
  // D-222: the RFP's exhibits.
  ...EXHIBIT_REVERSERS,
  // D-528: final QA that started by itself, when the act that started it is undone.
  ...FINAL_QA_REVERSERS,
  // D-270: a document review closed.
  ...EXPERT_DOCUMENT_REVERSERS,
  // D-524: Take off the list's withdrawn expert questions and department asks.
  ...NOT_IN_NEW_VERSION_REVERSERS,
  // D-572: a receipt taken back, and put back.
  ...RECEIPT_REVERSERS,
  // Undo of adding files to an RFP, and its Undo.
  ...REMOVE_FILES_REVERSERS,
};

/** The reverser for one event, when Undo this turn takes it: one of a kind it reverses, and one its reverser takes. */
export function reverserOf(e: WorkflowEventRow): Reverser | undefined {
  const r = REVERSERS[e.event_type];
  return r && (!r.takes || r.takes(e)) ? r : undefined;
}
