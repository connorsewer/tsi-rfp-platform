import { describe, expect, it } from "vitest";
import { locate, nextStagePath, stageProgress, STAGES } from "./stages";

const ALL_TABS = ["package", "extraction", "requirements", "decision", "plan", "drafting", "drafting/registry", "drafting/library", "review", "export", "submission", "submission/debrief", "timeline"];

describe("stages", () => {
  it("maps every existing tab segment onto exactly one stage", () => {
    const expected: Record<string, string> = {
      package: "package", extraction: "package", requirements: "package", decision: "decide", plan: "decide",
      drafting: "write", "drafting/registry": "write", "drafting/library": "write", review: "write", export: "submit", submission: "submit", "submission/debrief": "submit", timeline: "activity",
    };
    for (const tab of ALL_TABS) expect(locate(tab.split("/")).stage.key).toBe(expected[tab]);
  });

  it("picks the longest sub-view, so the registry isn't read as Answers", () => {
    expect(locate(["drafting", "registry"]).sub?.label).toBe("Facts registry");
    expect(locate(["drafting"]).sub?.label).toBe("Answers");
    expect(locate(["submission", "debrief"]).sub?.label).toBe("Debrief");
    expect(locate(["timeline"]).sub).toBeNull();
  });

  it("links every sub-view to an existing tab route", () => {
    for (const s of STAGES) for (const v of s.sub) expect(ALL_TABS).toContain(v.path);
  });

  it("writes progress from data and sends /rfps/[id] to the next act", () => {
    const f = { attested: true, extracted: true, hasDecision: true, hasTier: true, questions: 83, approved: 1 };
    expect(stageProgress("write", f).text).toBe("1 of 83 approved");
    expect(stageProgress("package", f).done).toBe(true);
    expect(nextStagePath(f)).toBe("drafting");
    expect(nextStagePath({ ...f, attested: false })).toBe("package");
    expect(nextStagePath({ ...f, hasTier: false })).toBe("decision");
    expect(nextStagePath({ ...f, approved: 83 })).toBe("export");
  });
});
