import { describe, expect, it } from "vitest";
import { factorLines, readableLocator, slaConsequence } from "./decision-view";

const fmt = (iso: string) => iso.slice(5, 10);
const now = new Date("2026-09-22T12:00:00.000Z");

describe("slaConsequence", () => {
  it("says what waiting until the due date leaves the plan", () => {
    expect(slaConsequence({ due: "2026-09-24T12:00:00.000Z", deadline: "2026-10-22T12:00:00.000Z", decidedAt: null, now, fmt })).toBe("Deciding on 09-24 leaves the plan 28 of its 30 days.");
  });

  it("reads past due and decided cases without a guess", () => {
    expect(slaConsequence({ due: "2026-09-21T12:00:00.000Z", deadline: "2026-10-22T12:00:00.000Z", decidedAt: null, now, fmt })).toMatch(/^The decision was due 09-21\. Each day/);
    expect(slaConsequence({ due: "2026-09-24T12:00:00.000Z", deadline: null, decidedAt: "2026-09-23T12:00:00.000Z", now, fmt })).toBe("Decided 09-23, inside the SLA.");
    expect(slaConsequence({ due: "2026-09-20T12:00:00.000Z", deadline: null, decidedAt: "2026-09-22T12:00:00.000Z", now, fmt })).toBe("Decided 09-22, 2 days after it was due.");
    expect(slaConsequence({ due: null, deadline: null, decidedAt: null, now, fmt })).toBe("The package set no decision date.");
  });
});

const PI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

describe("factorLines", () => {
  it("keeps the text, leads with the word and turns package citations into panel refs", () => {
    const lines = factorLines("Risk", [
      {
        text: " Short timeline ",
        citations: [
          { source_object_type: "package_item", source_object_id: PI, locator_value: "page 7" },
          { source_object_type: "content_item", source_object_id: "c1", locator_value: "x" },
          { source_object_type: "package_item", source_object_id: "gates", locator_value: "all_gates_unresolved" },
        ],
      },
      { text: "" },
    ]);
    expect(lines).toEqual([{ kind: "Risk", text: "Short timeline", cites: [{ ev: `chunk:${PI}:page 7`, label: "page 7" }] }]);
    expect(factorLines("Risk", undefined)).toEqual([]);
  });
});

describe("readableLocator (audit D-05)", () => {
  it("reads a sheet cell as a row and leaves page locators alone", () => {
    expect(readableLocator("Questions!B2")).toBe("Questions, row 2");
    expect(readableLocator("'Price Sheet'!$C$14")).toBe("Price Sheet, row 14");
    expect(readableLocator("page 7")).toBe("page 7");
  });
});
