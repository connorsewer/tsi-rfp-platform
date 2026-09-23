import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReviewForm } from "./review-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));
vi.mock("@/app/intake/actions", () => ({ classify: vi.fn(), convert: vi.fn(), review: vi.fn() }));

describe("ReviewForm (WO-UI-12)", () => {
  const html = renderToStaticMarkup(
    createElement(ReviewForm, {
      intake_event_id: "i",
      actor_id: "nikki.parker",
      already_reviewed: null,
      recommended_outcome: "passed_before_zoho",
      suggested: { rfp_name: "n", issuer_name: "i", line_of_business: null },
    }),
  );

  it("starts with no outcome selected", () => {
    const selected = html.match(/<option[^>]*selected[^>]*>/g) ?? [];
    expect(selected.length).toBeGreaterThan(0);
    for (const o of selected) expect(o).toMatch(/value=""/);
    expect(html).not.toMatch(/<input[^>]*type="radio"[^>]*\schecked/);
  });

  it("shows the suggestion beside the choice and says why submit is off", () => {
    expect(html).toContain("Suggested: passed before zoho");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Choose an outcome to record it.");
  });
});
