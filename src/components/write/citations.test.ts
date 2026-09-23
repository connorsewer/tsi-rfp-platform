import { describe, expect, it } from "vitest";
import { citationOrder, citedIds, flagPhrase, mapCitationMarkers, markPhrases, stripMarkers } from "./citations";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const set = [
  { content_item_id: A, rank: 3 },
  { content_item_id: B, rank: 1 },
];

describe("mapCitationMarkers", () => {
  it("turns markers into ranks and never keeps the raw id in text", () => {
    const segs = mapCitationMarkers(`RBAC is enforced. [${A}; ${B}] Done.`, set);
    expect(segs).toEqual([
      { kind: "text", text: "RBAC is enforced. " },
      { kind: "cite", targets: [{ content_item_id: A, rank: 3 }, { content_item_id: B, rank: 1 }] },
      { kind: "text", text: " Done." },
    ]);
    expect(segs.filter((s) => s.kind === "text").map((s) => (s as { text: string }).text).join("")).not.toContain(A);
  });

  it("falls back to a null rank for an id outside the set or with no snapshot", () => {
    expect(mapCitationMarkers(`x [${C}]`, set)[1]).toEqual({ kind: "cite", targets: [{ content_item_id: C, rank: null }] });
    expect(mapCitationMarkers(`x [${A}]`, null)[1]).toEqual({ kind: "cite", targets: [{ content_item_id: A, rank: null }] });
  });

  it("leaves text without markers alone", () => {
    expect(mapCitationMarkers("No sources here [1].", set)).toEqual([{ kind: "text", text: "No sources here [1]." }]);
  });

  it("orders pills by rank for the number keys and lists cited ids once", () => {
    const segs = mapCitationMarkers(`a [${A}] b [${B}, ${A}] c [${C}]`, set);
    expect(citationOrder(segs).map((t) => t.rank)).toEqual([1, 3, null]);
    expect(citedIds(`a [${A}] b [${B}, ${A}]`)).toEqual([A, B]);
  });
});

describe("markPhrases", () => {
  it("marks verbatim phrases case-insensitively and keeps the rest as text", () => {
    const out = markPhrases("We hold HITRUST certification today.", [{ phrase: "hitrust certification", tone: "blocked" }]);
    expect(out).toEqual([{ text: "We hold " }, { text: "HITRUST certification", mark: "blocked", detail: undefined }, { text: " today." }]);
  });

  it("skips paraphrases and resolves overlaps to the earlier phrase", () => {
    const out = markPhrases("4,900 staff across 12 sites", [
      { phrase: "4,900 staff", tone: "contradicts" },
      { phrase: "staff across", tone: "blocked" },
      { phrase: "a paraphrase not in the text", tone: "blocked" },
    ]);
    expect(out.map((p) => p.mark ?? null)).toEqual(["contradicts", null]);
  });
});

describe("flag text", () => {
  it("strips whole and split markers from a claim", () => {
    expect(stripMarkers(`RBAC applies. [${A}] More.`)).toBe("RBAC applies. More.");
    expect(stripMarkers("d-baf3-461d-9700-bb5608cc6b26] TSI has 4,900 employees.")).toBe("TSI has 4,900 employees.");
  });

  it("marks the number a number check quoted, else the claim", () => {
    expect(flagPhrase({ kind: "number_check", claim_text: "TSI has 4,900 employees.", detail: '"4,900 employees" is not what the registry says.' })).toBe("4,900 employees");
    expect(flagPhrase({ kind: "d3_certification", claim_text: "HITRUST certified", detail: "x" })).toBe("HITRUST certified");
  });
});
