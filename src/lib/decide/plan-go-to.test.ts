import { describe, expect, it } from "vitest";
import { NO_PAGE, planGoTo } from "./plan-go-to";
import { HAND_TASK_TYPE } from "./plan-edits";

describe("Go to on a plan row (Nikki, Nov 9)", () => {
  it("opens the page where a task's work is done", () => {
    expect(planGoTo("task", "gate_review", "r1")).toEqual({ href: "/rfps/r1/requirements?filter=gates", place: "Triage › Requirements" });
    expect(planGoTo("task", "drafting", "r1")).toEqual({ href: "/rfps/r1/drafting", place: "Draft › Answers" });
    expect(planGoTo("task", "Submission", "r1")).toEqual({ href: "/rfps/r1/export", place: "Submit › Export" });
  });

  it("opens the page a milestone waits on", () => {
    expect(planGoTo("milestone", "submission", "r1")).toEqual({ href: "/rfps/r1/submission", place: "Submit › Checklist" });
    expect(planGoTo("milestone", "final_qa", "r1")?.href).toBe("/rfps/r1/review/final-qa");
  });

  it("gives no link for a type it does not know, a task a person added, or the kick-off", () => {
    expect(planGoTo("task", "pricing_strategy", "r1")).toBeNull();
    expect(planGoTo("task", HAND_TASK_TYPE, "r1")).toBeNull();
    expect(planGoTo("task", null, "r1")).toBeNull();
    expect(planGoTo("milestone", "kickoff", "r1")).toBeNull();
    expect(planGoTo("task", "constructor", "r1")).toBeNull();
    expect(planGoTo("milestone", "toString", "r1")).toBeNull();
  });

  // The types on live on 9 Nov, from a read-only count (61 task types, 29 milestone types). Each one is decided: a page, or on purpose none.
  const LIVE = {
    task: [
      "drafting", "portal_entry", "finalization", "required_review", "submission", "kickoff", "response_drafting", "evidence_collection",
      "evidence_and_drafting", "revision", "submission_readiness", "ownership_validation", "kickoff_question", "integration", "approval",
      "submission_contingency", "review_gate", "requirements_mapping", "requirements_analysis", "pricing_preparation", "pricing", "owner_validation",
      "gate_review", "final_review", "evidence_assembly", "contingency", "compliance_mapping", "submission_verification", "submission_planning",
      "submission_compliance", "source_validation", "sme_input", "review_remediation", "review_preparation", "response_assembly",
      "resource_validation", "requirements_planning", "required_gate_review", "required_approval", "remediation", "receipt_verification",
      "quality_review", "pricing_coordination", "portal_readiness", "portal_finalization", "package_assembly", "package_approval",
      "legal_preparation", "kickoff_planning", "gate_verification", "gate_resolution", "gate_management", "finalization_and_submission",
      "final_release_review", "final_quality_control", "final_qa", "evidence_review", "evidence_compilation", "domain_response_coordination",
      "deadline_verification", "compliance_planning",
    ],
    milestone: [
      "kickoff", "submission_deadline", "draft_complete", "submission_target", "submission_ready", "review_complete", "gate_clearance",
      "first_draft", "finalization", "submission", "requirements_baseline", "internal_submission_target", "compliance_baseline", "approval",
      "submission_clearance", "specialist_review", "review_gates", "review_gate", "requirements_mapped", "required_reviews", "portal_ready",
      "plan_baseline", "package_ready", "package_finalized", "gates", "evidence_review", "drafting", "draft_ready", "content_freeze",
    ],
  } as const;

  it("decides every type on live: a page, or on purpose no page, never both", () => {
    for (const kind of ["task", "milestone"] as const) {
      const none = new Set<string>(NO_PAGE[kind]);
      const undecided = LIVE[kind].filter((t) => !planGoTo(kind, t, "r1") && !none.has(t));
      const both = LIVE[kind].filter((t) => planGoTo(kind, t, "r1") && none.has(t));
      expect(undecided, `${kind} types with no row in either list`).toEqual([]);
      expect(both, `${kind} types in both lists`).toEqual([]);
    }
  });
});
