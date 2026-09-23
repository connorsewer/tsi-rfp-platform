import { describe, expect, it } from "vitest";
import { WORKFLOW_EVENT_TYPES } from "@/lib/domain/enums";
import { eventLabel, familyLabel, familyOf, objectHome } from "./events";

describe("activity words", () => {
  it("gives every workflow event type a sentence-case label with no dots or underscores", () => {
    for (const t of WORKFLOW_EVENT_TYPES) {
      const l = eventLabel(t);
      expect(l).not.toMatch(/[._]/);
      expect(l[0]).toBe(l[0].toUpperCase());
    }
  });

  it("names families in words", () => {
    expect(familyLabel(familyOf("package_item.captured"))).toBe("Package item");
    expect(familyLabel("sme_question")).toBe("SME question");
    expect(familyLabel("bid_decision")).toBe("Bid decision");
  });

  it("sends a row to its stage, by related object or by family", () => {
    expect(objectHome("r", "response_item", "response_item.approved")).toEqual({ href: "/rfps/r/drafting", stage: "Write" });
    expect(objectHome("r", null, "bid_decision.recorded")).toEqual({ href: "/rfps/r/decision", stage: "Decide" });
    expect(objectHome("r", null, "export.docx_created")).toEqual({ href: "/rfps/r/export", stage: "Submit" });
    expect(objectHome("r", "ai_run", "ai_run.completed")).toBeNull();
  });
});
