import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IntakeDecisionForm } from "./review-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));
vi.mock("@/app/intake/actions", () => ({ classify: vi.fn(), classifyWaiting: vi.fn(), convert: vi.fn(), review: vi.fn(), addToRfp: vi.fn() }));

const item = {
  id: "i",
  subject: "Addendum 1",
  suggestedOutcome: "added_to_rfp",
  suggestedLob: null,
  lineBeside: null,
  addendumFor: { rfp_id: "r1", rfp_name: "Unity Health Bad Debt RFP", issuer_name: "Unity Health", why: "It mentions Unity Health." },
  noticeFor: null,
  convert: { rfp_name: "Addendum 1", issuer_name: "Unity Health", solicitation_number: "", rfx_type: "", due: "", due_said: null },
  fit: null,
};

describe("Intake decision form", () => {
  const html = renderToStaticMarkup(createElement(IntakeDecisionForm, { item, rfps: [{ rfp_id: "r1", rfp_name: "Unity Health Bad Debt RFP", issuer_name: "Unity Health" }], people: [{ person_id: "p1", name: "Dana Smith", hint: "Compliance", reach: "none" as const }] }));

  it("offers the same six outcomes as Today, none checked", () => {
    expect(html).not.toMatch(/<input[^>]*type="radio"[^>]*\schecked/);
    for (const o of ["Convert to an RFP", "Add to an existing RFP", "Route to an owner", "Keep for later", "Close, not tracked", "Close, declined before it reached the CRM"]) expect(html).toContain(o);
  });

  it("marks the RFP an addendum names, with no resting missing line", () => {
    expect(html).toContain("suggested");
    expect(html).toContain("Reads as an addendum to");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).not.toContain("Choose an outcome");
    expect(html).toContain("Records as");
  });
});
