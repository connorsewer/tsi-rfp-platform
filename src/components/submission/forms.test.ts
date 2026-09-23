import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FINAL_OUTCOME, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { AuthorizationForm, OutcomeForm } from "./forms";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const submit = async () => ({ ok: true, message: "" });

function selectedOptions(html: string) {
  return html.match(/<option[^>]*selected[^>]*>/g) ?? [];
}

describe("AuthorizationForm (WO-UI-12)", () => {
  const html = renderToStaticMarkup(createElement(AuthorizationForm, { rfpId: "r", actorId: "nikki.parker", methods: SUBMISSION_METHOD, defaultMethod: "portal", submit }));

  it("doesn't preselect the method, even when the package names one", () => {
    const selected = selectedOptions(html);
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatch(/value=""/);
    expect(html).toContain("Suggested: portal, from the package");
  });

  it("keeps submit disabled with the reason", () => {
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Choose a submission method to authorize.");
  });
});

describe("OutcomeForm (WO-UI-12)", () => {
  const html = renderToStaticMarkup(createElement(OutcomeForm, { rfpId: "r", actorId: "nikki.parker", outcomes: FINAL_OUTCOME, submit }));

  it("doesn't default the outcome to unknown", () => {
    const selected = selectedOptions(html);
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatch(/value=""/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Choose the final outcome to record it.");
  });
});
