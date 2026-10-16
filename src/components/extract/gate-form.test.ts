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
    expect(html).toMatch(/Recorded now: <span[^>]*>pass<\/span>/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).not.toContain("Choose a disposition.");
    expect(html).toContain("Records as <span");
  });

  it("leaves the suggestion to the rationale above it, with one submit (design plan)", () => {
    const html = renderToStaticMarkup(createElement(GateForm, { rfpId: "r", gateId: "g", current: "unresolved", suggested: "pass_candidate", actorId: "nikki.parker", record }));
    expect(html).not.toContain("Recorded now");
    expect(html).not.toMatch(/border-dashed/);
    expect(html.match(/type="submit"/g)).toHaveLength(1);
  });

  it("asks for an override reason only when the pick differs from the suggestion", () => {
    expect(differsFromSuggestion("pass_candidate", "pass")).toBe(false);
    expect(differsFromSuggestion("unresolved", "pass")).toBe(true);
    expect(differsFromSuggestion("conditional_candidate", "equivalent_control_accepted")).toBe(false);
    expect(differsFromSuggestion("likely_fail_candidate", "exception_approved")).toBe(true);
    expect(differsFromSuggestion(null, "pass")).toBe(false);
  });
});
