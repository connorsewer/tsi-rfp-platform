import { describe, expect, it } from "vitest";
import { planGoTo } from "./plan-go-to";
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
  });
});
