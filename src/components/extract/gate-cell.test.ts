import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GateView } from "@/lib/extract/requirements-view";
import { GateCell } from "./requirements-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

// D-448: a decided gate's cell names who decided it, never who made it, so "Pass · made by Nikki" can't read as Nikki's pass.

const madeByNikki: GateView = {
  gate_id: "g",
  category: "security",
  classification: "unresolved",
  rationale: "",
  confidence: 1,
  disposition: "unresolved",
  decided_by: null,
  deciders: [],
  by_experts: false,
  decided_at: null,
  notes: null,
  citations: [],
  proposable: false,
  proposed: null,
  made_by: { name: "Nikki Parker", at: "2026-11-07T15:00:00.000Z", via: "row" },
  removable: false,
  recategorizable: true,
  experts: [],
};
const passedByExperts: GateView = {
  ...madeByNikki,
  disposition: "pass",
  decided_by: "Mike Morris, Finance and Lisa Reese",
  deciders: [
    { name: "Mike Morris", department: false },
    { name: "Finance", department: true },
    { name: "Lisa Reese", department: false },
  ],
  by_experts: true,
  decided_at: "2026-11-08T15:00:00.000Z",
};
const cell = (gate: GateView, narrow = false) => renderToStaticMarkup(createElement(GateCell, { gate, narrow }));

describe("the Gate cell on Requirements says who decided a settled gate (D-448)", () => {
  it("names every expert asked on an experts' pass, not who made the gate, wide and narrow", () => {
    for (const narrow of [false, true]) {
      const html = cell(passedByExperts, narrow);
      expect(html).toContain("decided by Mike, Finance and Lisa");
      expect(html).toContain('title="Every expert asked said TSI meets it: Mike Morris, Finance and Lisa Reese"');
      expect(html).not.toContain("made by");
    }
  });

  it("names the person who recorded it on the gate form", () => {
    const html = cell({ ...madeByNikki, disposition: "fail", decided_by: "Joanna Smith", deciders: [{ name: "Joanna Smith", department: false }] });
    expect(html).toContain("decided by Joanna");
    expect(html).toContain('title="Decided by Joanna Smith"');
    expect(html).not.toContain("made by");
  });

  it("keeps \"made by\" on an open gate, wide and narrow", () => {
    expect(cell(madeByNikki)).toContain("made by Nikki");
    expect(cell(madeByNikki, true)).toContain("made by Nikki");
    expect(cell(madeByNikki)).not.toContain("decided by");
  });
});
