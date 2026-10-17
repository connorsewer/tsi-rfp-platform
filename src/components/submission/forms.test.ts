import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CONFIRMATION_TYPE, FINAL_OUTCOME, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { AuthorizationForm, OutcomeForm, ReceiptForm, ResolveMismatchForm } from "./forms";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const submit = async () => ({ ok: true, message: "" });
const checked = (html: string) => html.match(/<input[^>]*type="radio"[^>]*checked[^>]*>/g) ?? [];
const disabledSubmit = /<button[^>]*type="submit"[^>]*disabled/;

describe("AuthorizationForm", () => {
  const html = renderToStaticMarkup(
    createElement(AuthorizationForm, { rfpId: "r", methods: SUBMISSION_METHOD, suggestedMethod: "portal", unmet: [{ label: "Every question is approved", detail: "82 of 83 open." }], checksum: "3f9c".repeat(16), files: ["response.docx"], submit }),
  );

  it("doesn't preselect the method, even when the package names one", () => {
    expect(checked(html)).toHaveLength(0);
    // One select (S-2): nothing chosen, the placeholder shows; the package's own method is tagged inside the list.
    expect(html).toContain("Choose how it is submitted");
  });

  it("puts the unmet items and the checksum on top, with no resting missing line", () => {
    expect(html).toContain("1 blocking item is not met");
    expect(html).toContain("3f9c3f9c3f9c3f9c");
    expect(html).toMatch(disabledSubmit);
    expect(html).not.toContain("Choose how it&#x27;s being submitted.");
    expect(html).toContain("Records as");
  });

  it("leaves the count to the page when it already lists the items (one fact, one place)", () => {
    const linked = renderToStaticMarkup(
      createElement(AuthorizationForm, { rfpId: "r", methods: SUBMISSION_METHOD, unmet: [{ label: "Every question is approved", detail: "82 of 83 open." }], unmetListedAt: "#s-ready", checksum: "3f9c".repeat(16), files: [], submit }),
    );
    expect(linked).not.toContain("blocking item is not met");
    expect(linked).not.toContain("82 of 83 open.");
  });

  it("says there is no fingerprint yet before anything is exported", () => {
    const none = renderToStaticMarkup(createElement(AuthorizationForm, { rfpId: "r", methods: SUBMISSION_METHOD, unmet: [], checksum: "3f9c".repeat(16), files: [], submit }));
    expect(none).toContain("No fingerprint yet: nothing exported.");
    expect(none).not.toContain("3f9c3f9c");
  });
});

describe("OutcomeForm", () => {
  const html = renderToStaticMarkup(createElement(OutcomeForm, { rfpId: "r", outcomes: FINAL_OUTCOME, submit }));

  it("doesn't default the outcome to unknown", () => {
    expect(checked(html)).toHaveLength(0);
    expect(html).toMatch(disabledSubmit);
    expect(html).not.toContain("Choose the final outcome.");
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
