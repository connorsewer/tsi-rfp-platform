import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApprovePlanForm } from "./approve-plan-form";
import { DecisionForm } from "./decision-form";
import { PreDecisionForm } from "./predecision-form";
import { TierForm } from "./tier-form";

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

  it("names the act and the actor, and keeps submit disabled with the reason", () => {
    expect(submitButton(html)).toMatch(/disabled/);
    expect(submitButton(html)).toContain("Record pursue decision");
    expect(html).toContain("Records as <b");
    expect(html).toContain("Choose the lane.");
  });
});

describe("TierForm", () => {
  const html = renderToStaticMarkup(createElement(TierForm, { rfpId: "r", actorId: "nikki.parker", recommendedTier: "standard", submit }));

  it("preselects no tier and marks the suggested one", () => {
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expectNothingPreselected(html);
    expect(html).toContain("suggested");
    expect(html).not.toMatch(/gov-/);
  });

  it("keeps submit disabled with the reason", () => {
    expect(submitButton(html)).toMatch(/disabled/);
    expect(submitButton(html)).toContain("Assign tier");
    expect(html).toContain("Choose a tier.");
  });
});

describe("PreDecisionForm and ApprovePlanForm", () => {
  it("pre-decision work needs a rationale; plan approval's kick-off reason is optional (D-066)", () => {
    const pre = renderToStaticMarkup(
      createElement(PreDecisionForm, { rfpId: "r", actorId: "nikki.parker", defaultCapHours: 8, capApprover: "CRO", permitted: ["package_capture"], prohibited: ["pricing"], submit }),
    );
    expect(submitButton(pre)).toMatch(/disabled/);
    expect(submitButton(pre)).toContain("Authorize pre-decision work");
    const plan = renderToStaticMarkup(createElement(ApprovePlanForm, { rfpId: "r", actorId: "nikki.parker", submit }));
    expect(submitButton(plan)).not.toMatch(/\sdisabled(=""|\s|>)/);
    expect(submitButton(plan)).toContain("Approve the plan and start drafting");
    expect(plan).toContain("(optional)");
    const held = renderToStaticMarkup(createElement(ApprovePlanForm, { rfpId: "r", actorId: "nikki.parker", held: true, submit }));
    expect(held).not.toContain("kickoff_waiver_reason");
  });
});
