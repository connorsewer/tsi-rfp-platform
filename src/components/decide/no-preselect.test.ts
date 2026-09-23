import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DecisionForm } from "./decision-form";
import { TierForm } from "./tier-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const submit = async () => ({ ok: true, message: "" });

/** WO-UI-12: no always-human choice is preselected on first render. */
function expectNothingPreselected(html: string) {
  const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
  for (const r of radios) expect(r, r).not.toMatch(/\schecked/);
  const selected = html.match(/<option[^>]*selected[^>]*>/g) ?? [];
  for (const o of selected) expect(o, o).toMatch(/value=""/);
}

function submitButton(html: string) {
  return html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
}

describe("DecisionForm", () => {
  const html = renderToStaticMarkup(createElement(DecisionForm, { rfpId: "r", actorId: "nikki.parker", systemRecommendation: "needs_diligence", decisionPackageId: "p", submit }));

  it("preselects no decision and no source", () => {
    expect(html.match(/type="radio"/g)).toHaveLength(5);
    expectNothingPreselected(html);
  });

  it("shows the recommendation as a neutral dashed suggestion, not a governance hue", () => {
    expect(html).toContain("Suggested by the package");
    expect(html).toMatch(/border-dashed[^"]*"[^>]*>Suggested by the package/);
    expect(html).not.toMatch(/gov-(supports|unverified|contradicts|blocked|amber)/);
  });

  it("keeps submit disabled with the reason until a choice is made", () => {
    expect(submitButton(html)).toMatch(/disabled/);
    expect(html).toContain("Choose a decision to record it.");
  });
});

describe("TierForm", () => {
  const html = renderToStaticMarkup(createElement(TierForm, { rfpId: "r", actorId: "nikki.parker", recommendedTier: "standard", submit }));

  it("preselects no tier and marks the suggested one", () => {
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expectNothingPreselected(html);
    expect(html).toContain("Suggested");
    expect(html).not.toMatch(/gov-/);
  });

  it("keeps submit disabled with the reason", () => {
    expect(submitButton(html)).toMatch(/disabled/);
    expect(html).toContain("Choose a tier to assign it.");
  });
});
