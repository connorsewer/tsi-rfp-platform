import { describe, expect, it } from "vitest";
import { ASK_KIND_RULES, ASK_KINDS, askKind, askKindsWhere } from "./ask-kinds";

describe("what each kind of send asks (ask-kinds)", () => {
  it("has one row of rules for every kind the schema allows, and a row from before kinds reads as answer and confirm", () => {
    expect(Object.keys(ASK_KIND_RULES).sort()).toEqual([...ASK_KINDS].sort());
    expect(askKind(null)).toBe(ASK_KIND_RULES.answer_and_confirm);
  });

  it("says a form is one item that takes the completed copy, holds no section and counts on no gate", () => {
    expect(askKindsWhere((k) => k.form)).toEqual(["complete_form"]);
    expect(askKindsWhere((k) => k.coversGates)).toEqual(["confirm_only"]);
    expect(askKindsWhere((k) => k.rowByRow)).toEqual(["answer_and_confirm"]);
    expect(askKindsWhere((k) => k.takesFiles).sort()).toEqual(["complete_form", "confirm_only"]);
    expect(askKindsWhere((k) => !k.holdsRange)).toEqual(["complete_form"]);
    expect(askKind("complete_form").verdicts?.only).toEqual(["not_ours"]);
    expect(askKindsWhere((k) => !!k.verdicts)).toEqual(["complete_form"]);
  });

  it("words each kind's progress for the sender and the expert", () => {
    expect(askKind("complete_form").progress({ answered: 0, total: 1, cannot: 0 })).toBe("No copy back yet");
    expect(askKind("complete_form").close("Kelsey")).toBe("Close Kelsey's send");
    expect(askKind("confirm_only").progress({ answered: 0, total: 1, cannot: 0, closed: true })).toBe("Not answered");
    expect(askKind("confirm_only").onLink({ answered: 1, total: 1 })).toBe("1 of 1 answered");
    expect(askKind("answer_and_confirm").progress({ answered: 2, total: 5, cannot: 0 })).toBe("2 of 5 answered");
  });
});
