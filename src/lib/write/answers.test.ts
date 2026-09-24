import { describe, expect, it } from "vitest";
import { filterOf, landingRow, matchesFilter, nextOpenRow, sectionOf, type AnswerRow } from "./answers";

describe("answer list helpers", () => {
  it("groups by the first label segment", () => {
    expect(sectionOf("4.01")).toBe("Section 4");
    expect(sectionOf("B12.3")).toBe("Section B12");
    expect(sectionOf("Intro")).toBe("Other");
    expect(sectionOf(null)).toBe("Other");
  });

  it("files each row under one state filter", () => {
    expect(filterOf({ status: null, mine: false })).toBe("todraft");
    expect(filterOf({ status: "not_started", mine: false })).toBe("todraft");
    expect(filterOf({ status: "needs_domain_review", mine: false })).toBe("review");
    expect(filterOf({ status: "approved", mine: false })).toBe("approved");
    expect(filterOf({ status: "final", mine: false })).toBe("approved");
  });

  const row = (id: string, status: string | null, extra: Partial<AnswerRow> = {}): AnswerRow => ({
    requirement_id: id,
    label: id,
    text: `Question ${id}`,
    section: "Section 1",
    status,
    version: status ? 1 : null,
    flags: [],
    owner_id: null,
    owner_name: null,
    mine: false,
    flagged: false,
    ...extra,
  });
  const rows = [row("a", "approved", { mine: true }), row("b", null, { mine: true }), row("c", "drafted", { flagged: true }), row("d", "needs_source"), row("e", "drafted")];

  it("reads Needs me as mine and not yet approved, and Flagged as a blocked or contradicting claim (W-09)", () => {
    expect(rows.filter((r) => matchesFilter(r, "mine")).map((r) => r.requirement_id)).toEqual(["b"]);
    expect(rows.filter((r) => matchesFilter(r, "flagged")).map((r) => r.requirement_id)).toEqual(["c"]);
    expect(rows.filter((r) => matchesFilter(r, "review")).map((r) => r.requirement_id)).toEqual(["c", "d", "e"]);
  });

  it("lands on the first answer waiting for a read, and approving moves to the next one (W-09)", () => {
    expect(landingRow(rows, "all")?.requirement_id).toBe("c");
    expect(landingRow(rows, "todraft")?.requirement_id).toBe("b");
    expect(nextOpenRow(rows, "c", "all")?.requirement_id).toBe("d");
    expect(nextOpenRow(rows, "e", "all")?.requirement_id).toBe("c");
    expect(nextOpenRow([row("x", "drafted")], "x", "all")).toBeNull();
  });
});
