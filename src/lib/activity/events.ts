/**
 * activity.md (WO-UI-27). Words for the audit trail. Pure and client-safe: the page and the
 * evidence panel both read event types, families and actor kinds through here.
 */

const EVENT_LABEL: Record<string, string> = {
  "rfp.created": "RFP created",
  "rfp.state_changed": "RFP state changed",
  "rfp.owner_assigned": "Owner assigned",
  "rfp.details_edited": "RFP details edited",
  "requirement.owner_assigned": "Question owner assigned",
  "final_qa.started": "Final QA started",
  "final_qa.signed_off": "Final QA signed off",
  "final_qa.read": "Whole response read",
  "requirement.compliance_suggested": "Where instructions are met suggested",
  "intake_event.created": "Intake item received",
  "intake_event.classified": "Intake item classified",
  "intake_event.reviewed": "Intake item reviewed",
  "intake_event.converted": "Intake item became an RFP",
  "intake_event.added_to_rfp": "Intake item added to an RFP",
  "package_item.captured": "Package file added",
  "package_item.superseded": "Package file superseded",
  "package_item.text_extracted": "Package file read",
  "package.inventory_recorded": "Package inventory recorded",
  "package.completeness_changed": "Package completeness changed",
  "portal_checklist.attested": "Portal checklist attested",
  "extraction.run_started": "Extraction started",
  "extraction.field_recorded": "Field extracted",
  "extraction.field_confirmed": "Field confirmed",
  "extraction.requirements_recorded": "Requirements extracted",
  "requirement_gate.disposition_recorded": "Gate disposition recorded",
  "requirement.added": "Question added",
  "requirement.compliance_reopened": "Compliance reopened by an addendum",
  "package_item.addendum_requirements_read": "Addendum read for new questions",
  "requirement.edited": "Question corrected",
  "requirement.removed": "Question removed",
  "requirement.reworded_unlinked": "Questions marked as not the same",
  "required_artifact.added": "Required form or attachment added",
  "required_artifact.removed": "Required form or attachment removed",
  "package_item.corrected": "Package file details corrected",
  "decision_package.generated": "Decision package generated",
  "bid_decision.recorded": "Bid decision recorded",
  "predecision_work.authorized": "Pre-decision work authorized",
  "support_tier.assigned": "Support tier assigned",
  "support_tier.overridden": "Support tier assigned over the suggestion",
  "project_plan.generated": "Project plan generated",
  "milestone.status_changed": "Milestone status changed",
  "kickoff.waived": "Plan approved, kickoff waived",
  "kickoff.answers_recorded": "Kick-off answers recorded",
  "kickoff.questions_changed": "Kick-off questions changed",
  "task.owner_assigned": "Plan task assigned",
  "task.status_changed": "Plan task status changed",
  "task.added": "Plan task added",
  "task.renamed": "Plan task renamed",
  "task.due_changed": "Plan task due date changed",
  "task.removed": "Plan task removed",
  "milestone.renamed": "Milestone renamed",
  "milestone.date_changed": "Milestone date changed",
  "retrieval.snapshot_created": "Library sources retrieved",
  "response_item.drafted": "Answer drafted",
  "response_item.governance_checked": "Answer checked",
  "response_item.edited": "Answer edited",
  "response_item.approved": "Answer approved",
  "response_item.sent_back": "Answer sent back",
  "sme_question.drafted": "SME question drafted",
  "sme_question.dispatch_approved": "SME question approved to send",
  "sme_question.answered": "SME answer recorded",
  "sme_question.overdue": "SME question overdue",
  "sme_question.due_changed": "SME question due date changed",
  "buyer_question.drafted": "Question for the buyer written",
  "buyer_question.edited": "Question for the buyer edited",
  "buyer_question.sent": "Question sent to the buyer",
  "buyer_question.answered": "Buyer's answer recorded",
  "buyer_question.withdrawn": "Question for the buyer dropped",
  "buyer_question.suggested": "Questions for the buyer suggested",
  "buyer_question.suggestion_dropped": "Suggested question for the buyer dropped",
  "review_request.created": "Review link created",
  "review_request.revoked": "Review link withdrawn",
  "review_request.recorded": "Review recorded",
  "export.docx_created": "Word document exported",
  "export.xlsx_filled": "Questionnaire filled",
  "export.zoho_csv_created": "CRM CSV written",
  "content.import_completed": "Library imported",
  "content.trust_status_changed": "Library trust changed",
  "content.owner_assigned": "Library owner assigned",
  "required_artifact.none_confirmed": "Confirmed no required artifacts",
  "submission.authorized": "Submission authorized",
  "submission.receipt_recorded": "Submission receipt recorded",
  "outcome.recorded": "Outcome recorded",
  "outcome.debrief_recorded": "Debrief recorded",
  "outcome.notes_read": "Notice or debrief notes read",
  "outcome.debrief_edited": "Debrief edited",
  "response_item.outcome_marked": "Answer marked for reuse or rework",
  "ai_run.completed": "AI run completed",
  "agent_key.created": "Agent key made",
  "agent_key.changed": "Agent key changed",
  "agent_key.revoked": "Agent key revoked",
};

const FAMILY_LABEL: Record<string, string> = {
  rfp: "RFP",
  intake_event: "Intake",
  package_item: "Package item",
  package: "Package",
  portal_checklist: "Portal checklist",
  extraction: "Extraction",
  requirement_gate: "Requirement gate",
  requirement: "Requirement",
  required_artifact: "Required artifact",
  decision_package: "Decision package",
  bid_decision: "Bid decision",
  predecision_work: "Pre-decision work",
  support_tier: "Support tier",
  project_plan: "Project plan",
  milestone: "Milestone",
  kickoff: "Kickoff",
  task: "Plan task",
  retrieval: "Retrieval",
  response_item: "Answer",
  sme_question: "SME question",
  review_request: "Review link",
  export: "Export",
  content: "Library",
  submission: "Submission",
  outcome: "Outcome",
  ai_run: "AI run",
  final_qa: "Final QA",
  person: "People",
  domain_owner: "Subject owner",
  document_import: "Word round-trip",
  agent_key: "Agent key",
};

const sentence = (s: string) => {
  const w = s.replace(/[._]/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

export const eventLabel = (type: string) => EVENT_LABEL[type] ?? sentence(type);
export const familyOf = (type: string) => type.split(".")[0];
export const familyLabel = (family: string) => FAMILY_LABEL[family] ?? sentence(family);

const AI_WORK_NAME: Record<string, string> = {
  "AI-TASK-001": "Sorting incoming email",
  "AI-TASK-002": "Reading the package",
  "AI-TASK-003": "Extracting the details",
  "AI-TASK-004": "Splitting out requirements",
  "AI-TASK-005": "Go/no-go gate read",
  "AI-TASK-006": "Writing the decision package",
  "AI-TASK-007": "Recommending a support tier",
  "AI-TASK-008": "Drafting the kick-off plan",
  "AI-TASK-009": "Drafting answers",
  "AI-TASK-010": "Proposing library changes",
  "AI-TASK-011": "Drafting expert questions",
  "AI-TASK-012": "Summarizing library items",
  "AI-TASK-013": "Finding related words",
  "AI-TASK-014": "Meaning search",
  "AI-TASK-028": "Reading outcome notes",
  "AI-TASK-016": "Reading the whole response",
  "AI-TASK-017": "Suggesting questions for the buyer",
  "AI-TASK-029": "Finding where instructions are met",
  JUDGE: "Jev reads (checks and ranking)",
};

/** What an AI call was for, in plain words. Every judge read is one kind of work. */
export const aiWorkKey = (task_id: string, kind: string) => (kind === "judge" ? "JUDGE" : task_id);
export const aiWorkName = (key: string) => AI_WORK_NAME[key] ?? key;

/** The three kinds of actor as a person reads them. Integrations are the AI gateway and the CRM. */
export const ACTOR_KIND_LABEL: Record<string, string> = { user: "Person", system: "System", integration: "Integration" };

/** Where a related object is shown, by stage, so an audit row is one click from its evidence. */
const OBJECT_HOME: Record<string, { path: string; stage: string }> = {
  package_item: { path: "package", stage: "The RFP" },
  document_chunk: { path: "package", stage: "The RFP" },
  portal_checklist: { path: "package", stage: "The RFP" },
  rfp_opportunity: { path: "package", stage: "The RFP" },
  extracted_field: { path: "extraction", stage: "The RFP" },
  requirement: { path: "requirements", stage: "The RFP" },
  requirement_gate: { path: "requirements", stage: "The RFP" },
  decision_package: { path: "decision", stage: "Triage" },
  bid_decision: { path: "decision", stage: "Triage" },
  support_tier_assignment: { path: "decision", stage: "Triage" },
  predecision_authorization: { path: "decision", stage: "Triage" },
  project_milestone: { path: "plan", stage: "Plan & assign" },
  milestone: { path: "plan", stage: "Plan & assign" },
  task: { path: "plan", stage: "Plan & assign" },
  retrieval_snapshot: { path: "drafting", stage: "Draft" },
  response_item: { path: "drafting", stage: "Draft" },
  sme_question: { path: "review", stage: "Review" },
  review_request: { path: "review?view=packets", stage: "Review" },
  content_item: { path: "drafting/library", stage: "Draft" },
  submission_authorization: { path: "submission", stage: "Submit" },
  submission_receipt: { path: "submission", stage: "Submit" },
  outcome_record: { path: "submission/debrief", stage: "Debrief" },
};

/** Events with no related object still have a home by family. */
const FAMILY_HOME: Record<string, string> = {
  portal_checklist: "portal_checklist",
  package: "package_item",
  package_item: "package_item",
  extraction: "extracted_field",
  requirement_gate: "requirement_gate",
  decision_package: "decision_package",
  bid_decision: "bid_decision",
  predecision_work: "predecision_authorization",
  support_tier: "support_tier_assignment",
  project_plan: "task",
  milestone: "milestone",
  kickoff: "task",
  task: "task",
  retrieval: "retrieval_snapshot",
  response_item: "response_item",
  sme_question: "sme_question",
  review_request: "review_request",
  export: "submission_authorization",
  submission: "submission_authorization",
  required_artifact: "submission_authorization",
  outcome: "outcome_record",
};

export function objectHome(rfp_id: string, related_object_type: string | null, event_type: string): { href: string; stage: string } | null {
  const key = related_object_type && OBJECT_HOME[related_object_type] ? related_object_type : FAMILY_HOME[familyOf(event_type)];
  const home = key ? OBJECT_HOME[key] : undefined;
  if (!home) return null;
  const path = familyOf(event_type) === "export" ? "export" : home.path;
  return { href: `/rfps/${rfp_id}/${path}`, stage: home.stage };
}
