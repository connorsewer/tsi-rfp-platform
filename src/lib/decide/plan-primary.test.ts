import { describe, expect, it } from "vitest";
import { planPrimary } from "./plan-primary";

const quiet = { canConfirm: false, needsTier: false, needsPursue: false, needsOwner: false, unassigned: 0, hasPlan: true };

describe("planPrimary (D-657)", () => {
  it("is Assign questions while a question has no writer, and none once all have one", () => {
    expect(planPrimary({ ...quiet, unassigned: 3 })).toBe("assign");
    expect(planPrimary({ ...quiet, unassigned: 3, hasPlan: false })).toBe("assign");
    expect(planPrimary(quiet)).toBeNull();
    expect(planPrimary({ ...quiet, hasPlan: false })).toBe("draft");
  });

  it("gives way to the act the plan waits on", () => {
    const open = { ...quiet, unassigned: 3, hasPlan: false };
    expect(planPrimary({ ...open, needsOwner: true })).toBe("owner");
    expect(planPrimary({ ...open, needsOwner: true, needsPursue: true })).toBe("pursue");
    expect(planPrimary({ ...open, needsTier: true })).toBe("tier");
    expect(planPrimary({ ...open, canConfirm: true })).toBe("confirm");
  });
});
