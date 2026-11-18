/**
 * Nikki (Nov 9): "How do I work the milestones? This is not linking me to anything." A plan task or
 * milestone opens the page where its work is done. The model writes `task_type` and `milestone_type`
 * as free text (AI-TASK-008), so this is one explicit table of the types it writes, and a type that
 * is not in it gets no link: a wrong page is worse than none. The status is still kept by hand; a
 * status read from the work itself is a separate proposal.
 */

export interface PlanGoTo {
  /** Path under /rfps/<rfp_id>/, with any filter. */
  path: string;
  /** The page by the name it shows: "Stage › View". */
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

/**
 * Task types, as the plan writes them: every type on live on 9 Nov (61), plus the stub plan's. The types in
 * `NO_PAGE` are known and have no page that does their work (the kick-off and owners are on Plan itself;
 * pricing and legal work has no page of its own). A task a person added (`added_by_hand`) is not here either.
 */
const TASK: Record<string, PlanGoTo> = {
  // Gates and compliance: Requirements with the open gates.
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
  // Reading the RFP's questions.
  requirements_mapping: REQUIREMENTS,
  requirements_analysis: REQUIREMENTS,
  requirements_planning: REQUIREMENTS,
  // Facts and dates read from the RFP.
  verification: FIELDS,
  deadline_verification: FIELDS,
  // Writing the answers and their evidence.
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
  // Experts.
  domain_review: EXPERT_QUESTIONS,
  sme_review: EXPERT_QUESTIONS,
  sme_input: EXPERT_QUESTIONS,
  domain_response_coordination: EXPERT_QUESTIONS,
  // Approving answers.
  approval: TO_APPROVE,
  required_approval: TO_APPROVE,
  review: TO_APPROVE,
  required_review: TO_APPROVE,
  final_review: TO_APPROVE,
  quality_review: TO_APPROVE,
  review_preparation: TO_APPROVE,
  review_remediation: TO_APPROVE,
  final_release_review: TO_APPROVE,
  // Final QA.
  final_qa: FINAL_QA,
  final_quality_control: FINAL_QA,
  // Forms, buyer questions.
  forms: FORMS,
  buyer_questions: BUYER_QA,
  // The package and the submission.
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
  // Entering it in the buyer's portal: the files to upload.
  submission: EXPORT,
  portal_entry: EXPORT,
  portal_readiness: EXPORT,
  portal_finalization: EXPORT,
};

/** Milestone types: every type on live on 9 Nov (29), plus the stub plan's. */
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

/** Types on live that are known and on purpose get no link. The test holds every live type to one of the two lists. */
export const NO_PAGE = {
  task: ["kickoff", "kickoff_question", "kickoff_planning", "ownership_validation", "owner_validation", "resource_validation", "pricing", "pricing_preparation", "pricing_coordination", "legal_preparation", "integration", "remediation", "contingency"],
  milestone: ["kickoff", "plan_baseline"],
} as const;

/** Where a plan row's work is done, or null for a type not in the table. */
export function planGoTo(kind: "task" | "milestone", type: string | null | undefined, rfp_id: string): { href: string; place: string } | null {
  if (!type) return null;
  const table = kind === "task" ? TASK : MILESTONE;
  const key = type.trim().toLowerCase();
  // Own keys only: a type such as "constructor" must not reach the object's prototype.
  const to = Object.hasOwn(table, key) ? table[key] : null;
  return to ? { href: `/rfps/${rfp_id}/${to.path}`, place: to.place } : null;
}
