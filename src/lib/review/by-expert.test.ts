import { describe, expect, it } from "vitest";
import { askLine, groupByExpert } from "./by-expert";
import type { SmeRow } from "./sme-rows";

const NOW = new Date("2026-11-12T15:00:00.000Z");

let n = 0;
function row(over: Partial<SmeRow> & { who?: string | null }): SmeRow {
  const { who, ...rest } = over;
  n += 1;
  return {
    id: `q${n}`,
    subject: `Question ${n}`,
    body: "",
    status: "awaiting_response",
    domain: "general",
    due_at: "2026-11-14T22:00:00.000Z",
    created_at: "2026-11-10T15:00:00.000Z",
    requirement_id: `r${n}`,
    requirement_label: `1.0${n}`,
    response_item_id: null,
    response_version: null,
    person: who === null ? null : { id: who ?? "joel.smith", name: who === "mike.morris" ? "Mike Morris" : who === "casey.lee" ? "Casey Lee" : "Joel Smith", department: null, title: null, away_until: null },
    candidates: null,
    alternate: null,
    routing: "primary",
    dispatch: null,
    link: { on: true, has: true },
    answer: null,
    ...rest,
  };
}

describe("groupByExpert (D-527)", () => {
  it("puts one card per expert: late first, then most open, then name; nobody yet comes last", () => {
    const rows = [
      row({ who: "casey.lee" }),
      row({ who: "joel.smith", status: "answered", answer: { text: "Yes.", at: null, by: "joel.smith", note: null } }),
      row({ who: "joel.smith" }),
      row({ who: "mike.morris" }),
      row({ who: "mike.morris", status: "overdue", due_at: "2026-11-10T22:00:00.000Z" }),
      row({ who: null, status: "pending_dispatch_approval" }),
    ];
    const groups = groupByExpert(rows, NOW);
    expect(groups.map((g) => [g.name, g.answered, g.asks, g.late])).toEqual([
      ["Mike Morris", 0, 2, 1],
      ["Casey Lee", 0, 1, 0],
      ["Joel Smith", 1, 2, 0],
      ["No expert yet", 0, 1, 0],
    ]);
    // The groups add up to the page line, "No expert yet" included.
    expect(groups.reduce((n, g) => n + g.asks, 0)).toBe(6);
    expect(askLine(groups)).toBe("6 asks to 3 people. 1 answered.");
  });

  it("leaves withdrawn asks out of the counts and the rows", () => {
    const groups = groupByExpert([row({ who: "joel.smith" }), row({ who: "joel.smith", status: "withdrawn" })], NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].rows).toHaveLength(1);
    expect(groups[0].asks).toBe(1);
  });

  it("one question asked of two experts is two asks, one under each card, and the cards add up to the line", () => {
    const shared = { requirement_id: "r-shared", requirement_label: "2.4" };
    const rows = [
      row({ who: "joel.smith", ...shared, status: "answered", answer: { text: "We meet this.", at: null, by: "joel.smith", note: null } }),
      row({ who: "mike.morris", ...shared }),
    ];
    const groups = groupByExpert(rows, NOW);
    expect(groups.map((g) => `${g.name} ${g.answered} of ${g.asks}`)).toEqual(["Mike Morris 0 of 1", "Joel Smith 1 of 1"]);
    expect(askLine(groups)).toBe("2 asks to 2 people. 1 answered.");
  });

  it("does not call an ask late once the RFP's deadline has gone by", () => {
    const groups = groupByExpert([row({ who: "mike.morris", status: "overdue", due_at: "2026-11-10T22:00:00.000Z" })], NOW, false);
    expect(groups[0].late).toBe(0);
  });

  it("says nothing when there is nothing asked", () => {
    expect(groupByExpert([], NOW)).toEqual([]);
    expect(askLine([])).toBe("");
  });

  it("says one ask and one person in the singular", () => {
    const groups = groupByExpert([row({ who: "joel.smith" })], NOW);
    expect(askLine(groups)).toBe("1 ask to 1 person. 0 answered.");
  });
});
