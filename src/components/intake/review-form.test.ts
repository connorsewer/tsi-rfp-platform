import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OutcomeForm } from "./review-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));
vi.mock("@/app/intake/actions", () => ({ classify: vi.fn(), convert: vi.fn(), review: vi.fn() }));

describe("Intake OutcomeForm (WO-UI-28)", () => {
  const html = renderToStaticMarkup(createElement(OutcomeForm, { intake_event_id: "i", suggested: "passed_before_zoho" }));

  it("starts with no outcome checked", () => {
    expect(html).not.toMatch(/<input[^>]*type="radio"[^>]*\schecked/);
    expect(html).toContain("Route to an owner");
    expect(html).toContain("Close, passed before Zoho");
  });

  it("marks the suggestion, and says why submit is off", () => {
    expect(html).toContain("suggested");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Choose an outcome.");
    expect(html).toContain("Records as");
  });
});
