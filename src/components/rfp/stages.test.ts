import { describe, expect, it } from "vitest";
import { locate, nextStage, RFP_VIEWS, nextStagePath, stageOfState, stageProgress, STAGES, type StageFacts } from "./stages";

const ALL_TABS = ["package", "extraction", "requirements", "qa", "decision", "plan", "drafting", "drafting/registry", "drafting/library", "review", "export", "submission", "submission/debrief", "timeline"];

const F: StageFacts = { attested: true, extracted: true, hasDecision: true, hasTier: true, questions: 83, drafted: 83, approved: 1, planApproved: true, submitted: false, hasOutcome: false };

describe("stages", () => {
  it("maps every existing tab route onto Nikki's stages, The RFP and Activity apart", () => {
    const expected: Record<string, string | null> = {
      package: null, extraction: null, requirements: null, qa: null, decision: "triage", plan: "plan",
      drafting: "draft", "drafting/registry": "draft", "drafting/library": "draft", review: "review",
      export: "submit", submission: "submit", "submission/debrief": "debrief", timeline: null,
    };
    for (const tab of ALL_TABS) expect(locate(tab.split("/")).stage?.key ?? null).toBe(expected[tab]);
  });

  it("picks the longest sub-view, and reads Write's review filter as Review", () => {
    expect(locate(["drafting", "registry"]).sub?.label).toBe("Facts registry");
    expect(locate(["drafting"]).sub?.label).toBe("Answers");
    expect(locate(["drafting"], "filter=review&requirement=x").stage?.key).toBe("review");
    expect(locate(["drafting"], "filter=mine").stage?.key).toBe("draft");
    expect(locate(["submission", "debrief"]).stage?.key).toBe("debrief");
    expect(locate(["timeline"]).stage).toBeNull();
    expect(locate(["extraction"]).sub?.label).toBe("Fields");
  });

  it("links every sub-view to an existing tab route", () => {
    for (const v of [...STAGES.flatMap((s) => s.sub), ...RFP_VIEWS]) expect(ALL_TABS).toContain(v.path.split("?")[0]);
  });

  it("writes progress from data and sends /rfps/[id] to the first open stage", () => {
    expect(stageProgress("draft", F).done).toBe(true);
    expect(stageProgress("review", F).text).toBe(`${F.drafted - F.approved} to approve`);
    // One drafted and approved: the Review list is empty, so the tab shows no count.
    expect(stageProgress("review", { ...F, drafted: 1, approved: 1 }).text).toBeNull();
    expect(stageProgress("draft", { ...F, drafted: 10 }).text).toBe("10 of 83");
    expect(stageProgress("triage", F).done).toBe(true);
    expect(nextStagePath(F)).toBe("drafting?filter=review");
    expect(nextStage(F)).toBe("review");
    // D-151: the Triage checks hold the landing on Files only until a bid decision; unread files always do.
    expect(nextStagePath({ ...F, attested: false, hasDecision: false })).toBe("package");
    expect(nextStagePath({ ...F, attested: false })).toBe("drafting?filter=review");
    expect(nextStagePath({ ...F, extracted: false })).toBe("package");
    expect(nextStagePath({ ...F, hasTier: false })).toBe("decision");
    expect(nextStagePath({ ...F, drafted: 3 })).toBe("drafting");
    expect(nextStagePath({ ...F, approved: 83 })).toBe("submission");
    expect(nextStagePath({ ...F, approved: 83, submitted: true })).toBe("submission/debrief");
  });

  it("names every lifecycle state with one of the six stages", () => {
    expect(stageOfState("package_acquisition")).toBe("triage");
    expect(stageOfState("decision_pending")).toBe("triage");
    expect(stageOfState("planning")).toBe("plan");
    expect(stageOfState("drafting")).toBe("draft");
    expect(stageOfState("final_qa")).toBe("review");
    expect(stageOfState("submission_ready")).toBe("submit");
    expect(stageOfState("won_closed")).toBe("debrief");
  });
});
