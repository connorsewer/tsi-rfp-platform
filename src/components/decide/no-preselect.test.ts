import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ConfirmTierPlanForm } from "./confirm-tier-plan-form";
import { DecisionForm } from "./decision-form";
import { PreDecisionForm } from "./predecision-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const submit = async () => ({ ok: true, message: "" });

/** WO-UI-12 and decide.md: no always-human choice is preselected on first render. */
function expectNothingPreselected(html: string) {
  const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
  for (const r of radios) expect(r, r).not.toMatch(/\schecked/);
  const selected = html.match(/<option[^>]*selected[^>]*>/g) ?? [];
  for (const o of selected) expect(o, o).toMatch(/value=""/);
}

function submitButton(html: string) {
  return html.match(/<button[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
}

describe("DecisionForm", () => {
  const html = renderToStaticMarkup(createElement(DecisionForm, { rfpId: "r", actorId: "nikki.parker", systemRecommendation: "needs_diligence", decisionPackageId: "p", submit }));

  it("offers three lanes and five decisions, none preselected", () => {
    expect(html.match(/name="lane"/g)).toHaveLength(3);
    expect(html.match(/name="decision_choice"/g)).toHaveLength(5);
    expectNothingPreselected(html);
  });

  it("shows the recommendation as a neutral dashed suggestion, not a governance hue", () => {
    expect(html).toMatch(/border-dashed[^"]*"[^>]*>suggested</);
    expect(html).not.toMatch(/gov-(supports|unverified|contradicts|blocked|amber)/);
  });

  it("names the act and the actor, with no resting missing line", () => {
    expect(submitButton(html)).toMatch(/disabled/);
    // A5-07: the button names the outcome once one is picked; before that, the decision.
    expect(submitButton(html)).toContain("Record pursue decision");
    expect(html).toContain("Records as <span");
    // Rule 9 (D-198): what's missing shows only after an early press, never at rest.
    expect(html).not.toContain("Choose a decision.");
  });
});

describe("ConfirmTierPlanForm (AI plan 3.5)", () => {
  const html = renderToStaticMarkup(createElement(ConfirmTierPlanForm, { rfpId: "r", recommendedTier: "standard", plannedTier: "standard", submit }));

  it("preselects no tier and marks the suggested one", () => {
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expectNothingPreselected(html);
    expect(html).toContain("suggested");
    expect(html).not.toMatch(/gov-/);
  });

  it("is one act that stays live with no resting missing line; the kick-off reason is optional (D-066, D-198)", () => {
    expect(submitButton(html)).not.toMatch(/\sdisabled(=""|\s|>)/);
    expect(submitButton(html)).toContain("Confirm tier and plan");
    expect(html).not.toContain("Choose a tier.");
    expect(html).toContain("(optional)");
    const held = renderToStaticMarkup(createElement(ConfirmTierPlanForm, { rfpId: "r", recommendedTier: "standard", plannedTier: "standard", held: true, submit }));
    expect(held).not.toContain("(optional)");
  });

  it("shows a tier a person already recorded as chosen", () => {
    const mine = renderToStaticMarkup(createElement(ConfirmTierPlanForm, { rfpId: "r", recommendedTier: "standard", plannedTier: "white_glove", assignedTier: "white_glove", submit }));
    expect(mine.match(/<input[^>]*value="white_glove"[^>]*>/)?.[0]).toMatch(/\schecked/);
    expect(submitButton(mine)).not.toMatch(/\sdisabled(=""|\s|>)/);
  });
});

describe("PreDecisionForm", () => {
  it("pre-decision work needs a rationale", () => {
    const pre = renderToStaticMarkup(
      createElement(PreDecisionForm, { rfpId: "r", actorId: "nikki.parker", defaultCapHours: 8, capApprover: "CRO", permitted: ["package_capture"], prohibited: ["pricing"], submit }),
    );
    expect(submitButton(pre)).toMatch(/disabled/);
    expect(submitButton(pre)).toContain("Authorize pre-decision work");
  });
});
