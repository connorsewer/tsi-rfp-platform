import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GateView } from "@/lib/extract/requirements-view";
import { GateCell, MadeGateLine } from "./requirements-view";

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
  experts: [],
  redirected: false,
  choices: null,
  split: [],
  choice_of: null,
  chosen: null,
  under: null, group: null, signet_reason: null,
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
    const two = { ...passedByExperts, decided_by: "Mike Morris and Finance", deciders: passedByExperts.deciders.slice(0, 2) };
    for (const narrow of [false, true]) {
      const html = cell(two, narrow);
      expect(html).toContain("decided by Mike and Finance");
      expect(html).toContain("(Every expert asked said TSI meets it: Mike Morris and Finance)");
      expect(html).not.toContain("made by");
      // Design: a name is never cut; the words wrap under the verdict instead.
      expect(html).not.toMatch(/truncate[^>]*>decided by/);
      expect(html).toMatch(/whitespace-normal[^>]*>decided by/);
    }
  });

  it("says the first and how many others past two names, with every name on the hover", () => {
    const html = cell(passedByExperts);
    expect(html).toContain("decided by Mike and 2 others");
    expect(html).toContain("(Every expert asked said TSI meets it: Mike Morris, Finance and Lisa Reese)");
  });

  it("names the person who recorded it on the gate form", () => {
    const html = cell({ ...madeByNikki, disposition: "fail", decided_by: "Joanna Smith", deciders: [{ name: "Joanna Smith", department: false }] });
    expect(html).toContain("decided by Joanna");
    expect(html).toContain("(Decided by Joanna Smith)");
    expect(html).not.toContain("made by");
  });

  it("keeps \"made by\" on an open gate, never \"decided by\"", () => {
    expect(cell(madeByNikki)).toContain("made by Nikki");
    // D-578: on a phone a gate nobody was asked about yet says "Not sent" in place of who made it.
    expect(cell(madeByNikki, true)).toContain("Not sent");
    expect(cell(madeByNikki)).not.toContain("decided by");
    expect(cell(madeByNikki, true)).not.toContain("decided by");
  });
});

describe("the decided-by hover (D-448)", () => {
  const asked = (ids: string[]) => ids.map((id) => ({ person_id: id, name: id, status: "answered" as const, due_at: null, answered_at: null, answer: null, verdict: "meets" as const, via: "row" as const }));
  const two = { ...passedByExperts, decided_by: "Mike Morris and Lisa Reese", deciders: [{ name: "Mike Morris", department: false }, { name: "Lisa Reese", department: false }] };
  it("says every expert asked only when everyone asked said meets", () => {
    expect(cell({ ...two, experts: asked(["mike", "lisa"]) })).toContain("(Every expert asked said TSI meets it: Mike Morris and Lisa Reese)");
    expect(cell({ ...two, experts: [...asked(["mike", "lisa"]), { ...asked(["dana"])[0], verdict: null, status: "out" as const }] })).toContain("(Said TSI meets it: Mike Morris and Lisa Reese)");
  });
});

describe("the gate's detail says who made it, and waits for a person only while open (D-448)", () => {
  const line = (gate: GateView) => renderToStaticMarkup(createElement(MadeGateLine, { gate, zone: "America/Chicago" })).replace(/&#x27;|&rsquo;|’/g, "'");
  it("keeps the wait on an open gate", () => {
    expect(line(madeByNikki)).toMatch(/Gate made by Nikki Parker, .*\. Signet did not suggest it, so it waits for a person's decision\./);
  });
  it("drops the wait once the gate is decided", () => {
    const html = line(passedByExperts);
    expect(html).toMatch(/Gate made by Nikki Parker, .*\. Signet did not suggest it\./);
    expect(html).not.toContain("waits for a person");
  });
});

describe("an open gate's cell under the norm line is one line, and a suggested department looks suggested (D-618)", () => {
  const plain: GateView = { ...madeByNikki, made_by: null, classification: "pass_candidate" };
  const quiet = (gate: GateView, group: { name: string; state: "chosen" | "suggested" | "archived" } | null, blank = false) =>
    renderToStaticMarkup(createElement(GateCell, { gate, usualClass: "pass_candidate", quiet: true, blank, group }));

  it("says Signet's department with the dashed suggested tag, never as 'Suggested:' words, and leaves Open and Not sent to the norm line", () => {
    const html = quiet(plain, { name: "Compliance and legal", state: "suggested" });
    expect(html).toContain("Compliance and legal");
    expect(html).toContain("border-dashed");
    expect(html).not.toContain("Suggested:");
    expect(html).not.toContain("Not sent");
  });

  it("says a department a person chose as its name, with no tag", () => {
    const html = quiet(plain, { name: "Finance", state: "chosen" });
    expect(html).toContain("Finance");
    expect(html).not.toContain("border-dashed");
  });

  it("keeps the word Open among rows that are not gates, and draws blank only where every row is a gate", () => {
    expect(quiet(plain, null)).toContain(">Open<");
    expect(quiet(plain, null, true)).toBe('<span class="sr-only">Open gate</span>');
  });

  it("never cuts the department: with a differing class beside the longest name, the class is the part that wraps or is cut", () => {
    const html = quiet({ ...plain, classification: "conditional_candidate" }, { name: "Compliance and legal", state: "suggested" });
    expect(html).toMatch(/^<span class="[^"]*flex-wrap/);
    expect(html).toMatch(/<span class="[^"]*whitespace-normal[^"]*">Compliance and legal<\/span>/);
    expect(html).toMatch(/<span class="[^"]*truncate[^"]*">Conditional[^<]*<\/span>/);
    expect(html).not.toContain("Not sent");
  });
});
