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
    expect(filterOf({ status: null })).toBe("todraft");
    expect(filterOf({ status: "not_started" })).toBe("todraft");
    expect(filterOf({ status: "needs_domain_review" })).toBe("review");
    expect(filterOf({ status: "approved" })).toBe("approved");
    expect(filterOf({ status: "final" })).toBe("approved");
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
    risk_rank: null,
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

  it("lands on the riskiest answer and moves through the queue by risk, not list order (AI plan 3.6)", () => {
    const ranked = [row("a", "drafted", { risk_rank: 2 }), row("b", null), row("c", "drafted", { risk_rank: 0 }), row("d", "drafted", { risk_rank: 1 })];
    expect(landingRow(ranked, "all")?.requirement_id).toBe("c");
    expect(nextOpenRow(ranked, "c", "all")?.requirement_id).toBe("d");
    expect(nextOpenRow(ranked, "d", "all")?.requirement_id).toBe("a");
    expect(nextOpenRow(ranked, "a", "all")?.requirement_id).toBe("c");
  });
});
