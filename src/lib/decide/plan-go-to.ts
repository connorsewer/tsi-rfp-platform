/**
 * Nikki (Nov 9): a plan row opens the page where its work is done. The model writes types as free text (AI-TASK-008),
 * so a type not in the table gets no link: a wrong page is worse than none.
 */

export interface PlanGoTo {
  /** Path under /rfps/<rfp_id>/, with any filter. */
  path: string;
  /** "Stage › View" */
  place: string;
}

const REQUIREMENTS_GATES: PlanGoTo = { path: "requirements?filter=gates", place: "Triage › Requirements" };
const FIELDS: PlanGoTo = { path: "extraction", place: "Triage › Fields" };
const ANSWERS: PlanGoTo = { path: "drafting", place: "Draft › Answers" };
const TO_APPROVE: PlanGoTo = { path: "review/approve", place: "Review › To approve" };
const EXPERT_QUESTIONS: PlanGoTo = { path: "review", place: "Review › Expert questions" };
const FINAL_QA: PlanGoTo = { path: "review/final-qa", place: "Review › Final QA" };
const FORMS: PlanGoTo = { path: "requirements?filter=artifacts", place: "Forms and exhibits" };
const EXPORT: PlanGoTo = { path: "export", place: "Submit › Export" };
const CHECKLIST: PlanGoTo = { path: "submission", place: "Submit › Checklist" };
const BUYER_QA: PlanGoTo = { path: "qa", place: "Plan & assign › Buyer Q&A" };

const REQUIREMENTS: PlanGoTo = { path: "requirements", place: "Triage › Requirements" };

/** Every task type on live on 9 Nov plus the stub plan's. `NO_PAGE` types have no page of their own. */
const TASK: Record<string, PlanGoTo> = {
  gates: REQUIREMENTS_GATES,
  gate_review: REQUIREMENTS_GATES,
  review_gate: REQUIREMENTS_GATES,
  required_gate_review: REQUIREMENTS_GATES,
  gate_verification: REQUIREMENTS_GATES,
  gate_resolution: REQUIREMENTS_GATES,
  gate_management: REQUIREMENTS_GATES,
  compliance: REQUIREMENTS_GATES,
  compliance_mapping: REQUIREMENTS_GATES,
  compliance_planning: REQUIREMENTS_GATES,
  requirements_mapping: REQUIREMENTS,
  requirements_analysis: REQUIREMENTS,
  requirements_planning: REQUIREMENTS,
  verification: FIELDS,
  deadline_verification: FIELDS,
  drafting: ANSWERS,
  response_drafting: ANSWERS,
  evidence_and_drafting: ANSWERS,
  evidence_collection: ANSWERS,
  evidence_assembly: ANSWERS,
  evidence_compilation: ANSWERS,
  evidence_review: ANSWERS,
  source_validation: ANSWERS,
  revision: ANSWERS,
  response_assembly: ANSWERS,
  domain_review: EXPERT_QUESTIONS,
  sme_review: EXPERT_QUESTIONS,
  sme_input: EXPERT_QUESTIONS,
  domain_response_coordination: EXPERT_QUESTIONS,
  approval: TO_APPROVE,
  required_approval: TO_APPROVE,
  review: TO_APPROVE,
  required_review: TO_APPROVE,
  final_review: TO_APPROVE,
  quality_review: TO_APPROVE,
  review_preparation: TO_APPROVE,
  review_remediation: TO_APPROVE,
  final_release_review: TO_APPROVE,
  final_qa: FINAL_QA,
  final_quality_control: FINAL_QA,
  forms: FORMS,
  buyer_questions: BUYER_QA,
  package: CHECKLIST,
  package_assembly: CHECKLIST,
  package_approval: CHECKLIST,
  finalization: CHECKLIST,
  finalization_and_submission: CHECKLIST,
  submission_readiness: CHECKLIST,
  submission_verification: CHECKLIST,
  submission_planning: CHECKLIST,
  submission_compliance: CHECKLIST,
  submission_contingency: CHECKLIST,
  receipt_verification: CHECKLIST,
  submission: EXPORT,
  portal_entry: EXPORT,
  portal_readiness: EXPORT,
  portal_finalization: EXPORT,
};

/** Every milestone type on live on 9 Nov plus the stub plan's. */
const MILESTONE: Record<string, PlanGoTo> = {
  gates: REQUIREMENTS_GATES,
  gate_clearance: REQUIREMENTS_GATES,
  review_gate: REQUIREMENTS_GATES,
  review_gates: REQUIREMENTS_GATES,
  compliance_baseline: REQUIREMENTS_GATES,
  requirements_baseline: REQUIREMENTS,
  requirements_mapped: REQUIREMENTS,
  drafting: ANSWERS,
  first_draft: ANSWERS,
  draft_ready: ANSWERS,
  draft_complete: ANSWERS,
  content_complete: ANSWERS,
  content_freeze: ANSWERS,
  evidence_review: ANSWERS,
  domain_review: EXPERT_QUESTIONS,
  specialist_review: EXPERT_QUESTIONS,
  approval: TO_APPROVE,
  review_complete: TO_APPROVE,
  required_reviews: TO_APPROVE,
  final_qa: FINAL_QA,
  finalization: CHECKLIST,
  package_ready: CHECKLIST,
  package_finalized: CHECKLIST,
  submission: CHECKLIST,
  submission_ready: CHECKLIST,
  submission_target: CHECKLIST,
  submission_deadline: CHECKLIST,
  submission_clearance: CHECKLIST,
  internal_submission_target: CHECKLIST,
  portal_ready: EXPORT,
};

/** The test holds every live type to one of the two lists. */
export const NO_PAGE = {
  task: ["kickoff", "kickoff_question", "kickoff_planning", "ownership_validation", "owner_validation", "resource_validation", "pricing", "pricing_preparation", "pricing_coordination", "legal_preparation", "integration", "remediation", "contingency"],
  milestone: ["kickoff", "plan_baseline"],
} as const;

export function planGoTo(kind: "task" | "milestone", type: string | null | undefined, rfp_id: string): { href: string; place: string } | null {
  if (!type) return null;
  const table = kind === "task" ? TASK : MILESTONE;
  const key = type.trim().toLowerCase();
  // Own keys only: "constructor" must not reach the prototype.
  const to = Object.hasOwn(table, key) ? table[key] : null;
  return to ? { href: `/rfps/${rfp_id}/${to.path}`, place: to.place } : null;
}
