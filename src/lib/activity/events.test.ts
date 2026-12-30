import { describe, expect, it } from "vitest";
import { WORKFLOW_EVENT_TYPES } from "@/lib/domain/enums";
import { eventLabel, familyLabel, familyOf, objectHome } from "./events";

describe("activity words", () => {
  it("gives every workflow event type a sentence-case label with no dots or underscores", () => {
    for (const t of WORKFLOW_EVENT_TYPES) {
      const l = eventLabel(t);
      expect(l).not.toMatch(/[._]/);
      expect(l[0]).toBe(l[0].toUpperCase());
      // Its own words, not the fallback.
      expect(l, t).not.toBe("Something changed");
    }
    expect(eventLabel("nobody.wrote_this")).toBe("Something changed");
  });

  it("names families in words", () => {
    expect(familyLabel(familyOf("package_item.captured"))).toBe("Package item");
    expect(familyLabel("sme_question")).toBe("Expert question");
    expect(familyLabel("bid_decision")).toBe("Bid decision");
  });

  it("sends a row to its stage, by related object or by family", () => {
    expect(objectHome("r", "response_item", "response_item.approved")).toEqual({ href: "/rfps/r/drafting", stage: "Draft" });
    expect(objectHome("r", null, "bid_decision.recorded")).toEqual({ href: "/rfps/r/decision", stage: "Triage" });
    expect(objectHome("r", null, "export.docx_created")).toEqual({ href: "/rfps/r/export", stage: "Submit" });
    // Comments show only in All (D-658).
    expect(objectHome("r", null, "comment.added")).toEqual({ href: "/rfps/r/drafting/document?show=all", stage: "Draft" });
    expect(objectHome("r", "ai_run", "ai_run.completed")).toBeNull();
  });
});

describe("aiWork (AI plan phase 2)", () => {
  it("groups calls by kind of work, counting failures and stand-in reads", async () => {
    const { aiWork } = await import("./activity-view");
    const run = (o: Record<string, unknown>) => ({ kind: "generate", task_id: "AI-TASK-009", judge_adapter: null, status: "ok", latency_ms: 2000, cost_usd: 0.01, ...o }) as never;
    const work = aiWork([
      run({}),
      run({ status: "error", cost_usd: null }),
      run({ kind: "judge", task_id: "JUDGE", judge_adapter: "typesafe", cost_usd: 0, latency_ms: 500 }),
      run({ kind: "judge", task_id: "JUDGE", judge_adapter: "llm-fallback", cost_usd: 0.001, latency_ms: 1500 }),
    ]);
    expect(work).toEqual([
      { key: "AI-TASK-009", name: "Drafting answers", calls: 2, failed: 1, stand_in: 0, avg_seconds: 2, cost_usd: 0.01, runs: [] },
      { key: "JUDGE", name: "Checks and ranking", calls: 2, failed: 0, stand_in: 1, avg_seconds: 1, cost_usd: 0.001, runs: [] },
    ]);
  });
});
