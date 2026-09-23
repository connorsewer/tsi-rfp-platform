import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GateForm, differsFromSuggestion } from "./gate-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const record = async () => ({ ok: true, message: "" });

describe("GateForm (WO-UI-12, WO-UI-23)", () => {
  it("doesn't preselect a disposition, even the current one", () => {
    const html = renderToStaticMarkup(createElement(GateForm, { rfpId: "r", gateId: "g", current: "pass", actorId: "nikki.parker", record }));
    expect(html.match(/type="radio"/g)).toHaveLength(6);
    expect(html).not.toMatch(/<input[^>]*checked/);
    expect(html).toContain("Now: Pass");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Choose a disposition.");
    expect(html).toContain("Records as <b");
  });

  it("shows the system classification as a dashed suggested chip", () => {
    const html = renderToStaticMarkup(createElement(GateForm, { rfpId: "r", gateId: "g", current: "unresolved", suggested: "pass_candidate", actorId: "nikki.parker", record }));
    expect(html).toContain("Likely pass");
    expect(html).toMatch(/border-dashed/);
    expect(html).toContain("suggested");
    expect(html).not.toContain("Now:");
  });

  it("asks for an override reason only when the pick differs from the suggestion", () => {
    expect(differsFromSuggestion("pass_candidate", "pass")).toBe(false);
    expect(differsFromSuggestion("unresolved", "pass")).toBe(true);
    expect(differsFromSuggestion("conditional_candidate", "equivalent_control_accepted")).toBe(false);
    expect(differsFromSuggestion("likely_fail_candidate", "exception_approved")).toBe(true);
    expect(differsFromSuggestion(null, "pass")).toBe(false);
  });
});
