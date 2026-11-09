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

/** Task types, as the plan writes them. A task a person added (`hand`) has no type to go by. */
const TASK: Record<string, PlanGoTo> = {
  verification: FIELDS,
  gates: REQUIREMENTS_GATES,
  gate_review: REQUIREMENTS_GATES,
  compliance: REQUIREMENTS_GATES,
  drafting: ANSWERS,
  domain_review: EXPERT_QUESTIONS,
  sme_review: EXPERT_QUESTIONS,
  approval: TO_APPROVE,
  review: TO_APPROVE,
  final_qa: FINAL_QA,
  forms: FORMS,
  buyer_questions: BUYER_QA,
  package: CHECKLIST,
  submission: EXPORT,
};

/** Milestone types. The kick-off is on Plan itself, so it has no link. */
const MILESTONE: Record<string, PlanGoTo> = {
  content_complete: ANSWERS,
  domain_review: EXPERT_QUESTIONS,
  approval: TO_APPROVE,
  final_qa: FINAL_QA,
  submission: CHECKLIST,
};

/** Where a plan row's work is done, or null for a type not in the table. */
export function planGoTo(kind: "task" | "milestone", type: string | null | undefined, rfp_id: string): { href: string; place: string } | null {
  if (!type) return null;
  const to = (kind === "task" ? TASK : MILESTONE)[type.trim().toLowerCase()];
  return to ? { href: `/rfps/${rfp_id}/${to.path}`, place: to.place } : null;
}
