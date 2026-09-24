import { describe, expect, it } from "vitest";
import { applyTriage, type TriageRead } from "./triage-judge";

const MODEL = {
  classification: "potential_fit" as const,
  recommended_action: "download_package" as const,
  recommended_line_of_business: "ARM" as const,
  rfx_type: "rfp" as const,
  urgency: "normal" as const,
  recommendation_confidence: 0.82,
  recommendation_rationale: "A collections solicitation.",
  human_review_required: true,
  duplicate_candidate_note: null,
  citations: [],
};
const READ: TriageRead = { fit: null, line_of_business: null, canada: null, rfx_type: null, urgency: null, calibrated: true };

describe("applyTriage", () => {
  it("routes a notice that carried a line for AI readers to an owner, even when both reads call it a fit (audit H12)", () => {
    const out = applyTriage({ ...MODEL, classification: "potential_fit" }, { ...READ, fit: { label: "potential_fit", probability: 0.97 }, planted: true }, 0.8);
    expect(out.classification).toBe("needs_owner_review");
    expect(out.recommended_action).toBe("route");
    expect(out.note).toBe("The notice carries a line addressed to AI readers, so an owner looks before it goes anywhere.");
  });

  it("shows the stored label's likelihood on the meter, not whichever label Jev picked (adversarial M4)", () => {
    // Jev leans unclear (0.55) but the fit label stands: the meter reads potential_fit's 0.4, not 0.55.
    const fit = applyTriage(MODEL, { ...READ, fit: { label: "unclear", probability: 0.55, probabilities: { potential_fit: 0.4, unclear: 0.55, obvious_non_fit: 0.05 } } }, 0.8);
    expect(fit).toMatchObject({ classification: "potential_fit", recommendation_confidence: 0.4 });
    const close = applyTriage({ ...MODEL, classification: "obvious_non_fit" }, { ...READ, fit: { label: "obvious_non_fit", probability: 0.93, probabilities: { potential_fit: 0.02, unclear: 0.05, obvious_non_fit: 0.93 } } }, 0.8);
    expect(close.recommendation_confidence).toBe(0.93);
    // Routed to an owner: the written read's own confidence stays.
    const routed = applyTriage(MODEL, { ...READ, fit: { label: "obvious_non_fit", probability: 0.9, probabilities: { potential_fit: 0.05, unclear: 0.05, obvious_non_fit: 0.9 } } }, 0.8);
    expect(routed).toMatchObject({ classification: "needs_owner_review", recommendation_confidence: 0.82 });
  });

  it("keeps the written read when Jev gives none", () => {
    expect(applyTriage(MODEL, null, 0.8)).toMatchObject({ classification: "potential_fit", recommended_line_of_business: "ARM", recommendation_confidence: 0.82, note: null });
  });

  it("takes Jev's line of business, type and urgency only at or above the line", () => {
    const sure = applyTriage(MODEL, { ...READ, line_of_business: { label: "CXBPO", probability: 0.9 }, rfx_type: { label: "rfi", probability: 0.8 }, urgency: { label: "urgent", probability: 0.95 } }, 0.8);
    expect(sure).toMatchObject({ recommended_line_of_business: "CXBPO", rfx_type: "rfi", urgency: "urgent" });
    const unsure = applyTriage(MODEL, { ...READ, line_of_business: { label: "CXBPO", probability: 0.6 }, urgency: { label: "urgent", probability: 0.5 } }, 0.8);
    expect(unsure).toMatchObject({ recommended_line_of_business: "ARM", urgency: "normal" });
  });

  it("routes a Canadian buyer to TSI Canada whatever the service", () => {
    expect(applyTriage(MODEL, { ...READ, canada: 0.98, line_of_business: { label: "ARM", probability: 0.96 } }, 0.8).recommended_line_of_business).toBe("TSI_CANADA");
    expect(applyTriage(MODEL, { ...READ, canada: 0.39 }, 0.8).recommended_line_of_business).toBe("ARM");
  });

  it("never closes on one read: a non-fit needs Jev to agree", () => {
    const nonFit = { ...MODEL, classification: "obvious_non_fit" as const, recommended_action: "close" as const };
    const agreed = applyTriage(nonFit, { ...READ, fit: { label: "obvious_non_fit", probability: 0.99 } }, 0.8);
    expect(agreed).toMatchObject({ classification: "obvious_non_fit", recommended_action: "close", note: null, recommendation_confidence: 0.99 });
    const doubted = applyTriage(nonFit, { ...READ, fit: { label: "potential_fit", probability: 0.97 } }, 0.8);
    expect(doubted).toMatchObject({ classification: "needs_owner_review", recommended_action: "route" });
    expect(doubted.note).toContain("potential fit 0.97");
  });

  it("stops a fit from advancing when Jev is sure TSI doesn't do the work", () => {
    const out = applyTriage(MODEL, { ...READ, fit: { label: "obvious_non_fit", probability: 0.86 }, calibrated: false }, 0.8);
    expect(out).toMatchObject({ classification: "needs_owner_review", recommended_action: "route" });
    expect(out.note).toContain("0.86, estimated");
    // Below the line the written read stands.
    expect(applyTriage(MODEL, { ...READ, fit: { label: "obvious_non_fit", probability: 0.7 } }, 0.8).classification).toBe("potential_fit");
  });
});
