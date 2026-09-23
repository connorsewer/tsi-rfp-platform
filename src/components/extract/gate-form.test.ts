import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GateForm } from "./gate-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const record = async () => ({ ok: true, message: "" });

describe("GateForm (WO-UI-12)", () => {
  it("doesn't preselect the current disposition", () => {
    const html = renderToStaticMarkup(createElement(GateForm, { rfpId: "r", gateId: "g", current: "pass", actorId: "nikki.parker", record }));
    const selected = html.match(/<option[^>]*selected[^>]*>/g) ?? [];
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatch(/value=""/);
    expect(html).toContain("Now: Pass");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain("Choose a disposition to record it.");
  });

  it("shows the system classification as a dashed suggested chip", () => {
    const html = renderToStaticMarkup(createElement(GateForm, { rfpId: "r", gateId: "g", current: "unresolved", suggested: "pass_candidate", actorId: "nikki.parker", record }));
    expect(html).toContain("Likely pass");
    expect(html).toMatch(/border-dashed/);
    expect(html).toContain("suggested");
    expect(html).not.toContain("Now:");
  });
});
