import { CHANGE_HOME_ACTIONS } from "@/lib/library/change-home";
import { FACT_HOME_ACTIONS } from "@/lib/facts/fact-home";
import { PLAN_ACTIONS } from "@/lib/decide/plan-actions";
import { REQUIREMENT_ACTIONS } from "@/lib/extract/requirement-actions";
import { SUBMISSION_ACTIONS } from "@/lib/export/submission-actions";
import { MATRIX_ACTIONS } from "@/lib/export/matrix-actions";
import { RESPONSE_ACTIONS } from "@/lib/response/actions";
import { SHEET_MARK_ACTIONS } from "@/lib/export/sheet-mark-actions";
import { ANSWER_FIELD_ACTIONS } from "@/lib/write/answer-field-actions";
import { SECTION_ACTIONS } from "@/lib/write/section-actions";
import { ANSWER_ACTIONS } from "@/lib/write/answer-actions";
import { WRITER_WORD_ACTIONS } from "@/lib/write/writer-word-actions";
import { CHECKBOX_ACTIONS } from "@/lib/write/checkbox-actions";
import { DRAFT_ACTIONS } from "@/lib/draft/draft-actions";
import { DRAFTING_ACTIONS } from "@/lib/draft/drafting-actions";
import { OWNER_ACTIONS } from "@/lib/write/owner-actions";
import { EXPERT_ACTIONS } from "@/lib/write/expert-actions";
import { CHECKED_ACTIONS } from "@/lib/extract/checked-actions";
import { GO_NO_GO_ACTIONS } from "@/lib/go-no-go/actions";
import { SME_ACTIONS } from "@/lib/review/sme-actions";
import { LINK_ACTIONS } from "@/lib/review/link-actions";
import { PROPOSAL_ACTIONS } from "@/lib/export/proposal/proposal-actions";
import { FORMAT_ACTIONS } from "@/lib/response/format-actions";
import { REGISTRY_ACTIONS } from "@/lib/facts/registry-actions";
import { FACT_SECTION_ACTIONS } from "@/lib/facts/section-acts";
import { REVIEW_ANSWER_ACTIONS } from "@/lib/review/answer-actions";
import { BUYER_ACTIONS } from "@/lib/rfp/buyer-actions";
import { WORK_ACTIONS } from "@/lib/rfp/work-actions";
import { DIRECTORY_ACTIONS } from "@/lib/people/directory-actions";
import { PACKAGE_ACTIONS } from "@/lib/ingest/package-actions";
import { DECISION_ACTIONS } from "@/lib/decide/decision-actions";
import { STEP_ACTIONS } from "@/lib/chain/step-actions";
import { INTAKE_ACTIONS } from "@/lib/intake/intake-actions";
import { AREA_ACTIONS } from "@/lib/people/area-actions";
import { DEPARTMENT_ACTIONS } from "@/lib/people/department-actions";
import { DEPARTMENT_ASK_ACTIONS } from "@/lib/people/department-ask-actions";
import { CRM_ACTIONS } from "@/lib/crm/crm-actions";
import { PORTAL_ACTIONS } from "@/lib/portals/portal-actions";
import { DEBRIEF_ACTIONS } from "@/lib/outcomes/debrief-actions";
import { FIELD_ACTIONS } from "@/lib/extract/field-actions";
import { LIBRARY_ACTIONS } from "@/lib/library/library-actions";
import { COMMENT_ACTIONS } from "@/lib/comments/comment-actions";
import { INSIGHT_ACTIONS } from "@/lib/insights/insight-actions";
import { ASK_FILE_ACTIONS } from "@/lib/attached/actions";
import { NOTE_ACTIONS } from "@/lib/ask-notes/actions";
import { EXHIBIT_ACTIONS } from "@/lib/exhibits/actions";
import { FEEDBACK_ACTIONS } from "@/lib/feedback/actions";
import { EXPERT_DOCUMENT_ACTIONS } from "@/lib/review/expert-document-actions";
import { EXPERT_PAGE_ACTIONS } from "@/lib/review/expert-page-actions";
import { REMINDER_ACTIONS } from "@/lib/review/reminder-actions";
import { GATES_EXPORT_ACTIONS } from "@/lib/extract/gates-export-actions";
import { FORM_ACTIONS } from "@/lib/forms/form-actions";
import type { GateSet } from "@/lib/shell/action-scan";
import type { ActionDef } from "./define";

/**
 * Every action definition, by name. Definitions live in `lib/`, beside the code
 * they run. The registry never imports a `"use server"` file: 45 of the 46 import `next/headers`
 * or `next/cache`, and some modules they load register job kinds as they load. Which exported
 * actions serve which definition is read from those files' text (`shell/action-scan.ts`).
 */
export const REGISTRY = {
  ...PLAN_ACTIONS,
  ...REQUIREMENT_ACTIONS,
  ...SUBMISSION_ACTIONS,
  ...MATRIX_ACTIONS,
  ...RESPONSE_ACTIONS,
  ...SHEET_MARK_ACTIONS,
  ...ANSWER_FIELD_ACTIONS,
  ...SECTION_ACTIONS,
  ...CHANGE_HOME_ACTIONS,
  ...FACT_HOME_ACTIONS,
  ...ANSWER_ACTIONS,
  ...WRITER_WORD_ACTIONS,
  ...CHECKBOX_ACTIONS,
  ...DRAFT_ACTIONS,
  ...DRAFTING_ACTIONS,
  ...OWNER_ACTIONS,
  ...EXPERT_ACTIONS,
  ...CHECKED_ACTIONS,
  ...GO_NO_GO_ACTIONS,
  ...SME_ACTIONS,
  ...LINK_ACTIONS,
  ...PROPOSAL_ACTIONS,
  ...FORMAT_ACTIONS,
  ...REGISTRY_ACTIONS,
  ...FACT_SECTION_ACTIONS,
  ...REVIEW_ANSWER_ACTIONS,
  ...BUYER_ACTIONS,
  ...WORK_ACTIONS,
  ...DIRECTORY_ACTIONS,
  ...PACKAGE_ACTIONS,
  ...DECISION_ACTIONS,
  ...STEP_ACTIONS,
  ...INTAKE_ACTIONS,
  ...AREA_ACTIONS,
  ...DEPARTMENT_ACTIONS,
  ...DEPARTMENT_ASK_ACTIONS,
  ...CRM_ACTIONS,
  ...PORTAL_ACTIONS,
  ...DEBRIEF_ACTIONS,
  ...FIELD_ACTIONS,
  ...LIBRARY_ACTIONS,
  ...COMMENT_ACTIONS,
  ...INSIGHT_ACTIONS,
  ...ASK_FILE_ACTIONS,
  ...NOTE_ACTIONS,
  ...EXHIBIT_ACTIONS,
  ...FEEDBACK_ACTIONS,
  ...EXPERT_DOCUMENT_ACTIONS,
  ...EXPERT_PAGE_ACTIONS,
  ...REMINDER_ACTIONS,
  ...GATES_EXPORT_ACTIONS,
  ...FORM_ACTIONS,
};

export type Registry = typeof REGISTRY;
export type ActionName = keyof Registry;

export const definitions = (): ActionDef[] => Object.values(REGISTRY) as ActionDef[];

const isName = (name: string): name is ActionName => Object.hasOwn(REGISTRY, name);

/**
 * For the gate table: a definition's `who` is the gate its button reaches (`serverAction` checks it on the request).
 * Never `operator`: the platform's controls are ASK_EXCLUDED, and `action-gates.test.ts` fails on one that serves a definition.
 */
export function definitionGates(name: string): GateSet | undefined {
  if (!isName(name)) return undefined;
  const who = REGISTRY[name].who;
  return [who === "super_admin" ? "superAdmin" : who === "keeper" ? "keeper" : "writer"];
}
