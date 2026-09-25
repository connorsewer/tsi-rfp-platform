import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CONFIRMATION_TYPE, FINAL_OUTCOME, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { AuthorizationForm, OutcomeForm, ReceiptForm, ResolveMismatchForm } from "./forms";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const submit = async () => ({ ok: true, message: "" });
const checked = (html: string) => html.match(/<input[^>]*type="radio"[^>]*checked[^>]*>/g) ?? [];
const disabledSubmit = /<button[^>]*type="submit"[^>]*disabled/;

describe("AuthorizationForm (WO-UI-26)", () => {
  const html = renderToStaticMarkup(
    createElement(AuthorizationForm, { rfpId: "r", methods: SUBMISSION_METHOD, suggestedMethod: "portal", unmet: [{ label: "Every question is approved", detail: "82 of 83 open." }], checksum: "3f9c".repeat(16), files: [], submit }),
  );

  it("doesn't preselect the method, even when the package names one", () => {
    expect(checked(html)).toHaveLength(0);
    expect(html).toContain("suggested");
  });

  it("puts the unmet items and the checksum on top, and keeps submit disabled with the reason", () => {
    expect(html).toContain("1 blocking item is not met");
    expect(html).toContain("3f9c3f9c3f9c3f9c");
    expect(html).toMatch(disabledSubmit);
    expect(html).toContain("Choose how it&#x27;s being submitted.");
    expect(html).toContain("Records as");
  });
});

describe("OutcomeForm (WO-UI-26)", () => {
  const html = renderToStaticMarkup(createElement(OutcomeForm, { rfpId: "r", outcomes: FINAL_OUTCOME, submit }));

  it("doesn't default the outcome to unknown", () => {
    expect(checked(html)).toHaveLength(0);
    expect(html).toMatch(disabledSubmit);
    expect(html).toContain("Choose the final outcome.");
  });
});

describe("ReceiptForm and ResolveMismatchForm", () => {
  it("start with nothing picked", () => {
    const receipt = renderToStaticMarkup(createElement(ReceiptForm, { rfpId: "r", methods: SUBMISSION_METHOD, confirmationTypes: CONFIRMATION_TYPE, authorizedMethod: "portal", submit }));
    expect(checked(receipt)).toHaveLength(0);
    const resolve = renderToStaticMarkup(createElement(ResolveMismatchForm, { rfpId: "r", dealStatus: "Closed Lost", disposition: "Awarded to TSI", outcomes: FINAL_OUTCOME, submit }));
    expect(checked(resolve)).toHaveLength(0);
    expect(resolve).toContain("The CRM says <b");
    expect(resolve).not.toContain('value="unknown"');
  });
});
