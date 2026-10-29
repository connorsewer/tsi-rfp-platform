import { describe, expect, it } from "vitest";
import { citationAtoms, citationOrder, citedIds, clipPieces, flagPhrase, mapCitationMarkers, markersForEditing, markPhrases, readableCitations, splitLastSentence, stripMarkers, stripMarkersKeepLines } from "./citations";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const set = [
  { content_item_id: A, rank: 3 },
  { content_item_id: B, rank: 1 },
];

describe("mapCitationMarkers", () => {
  it("turns markers into ranks, in ascending order, and never keeps the raw id in text", () => {
    const segs = mapCitationMarkers(`RBAC is enforced. [${A}; ${B}] Done.`, set);
    expect(segs).toEqual([
      { kind: "text", text: "RBAC is enforced. " },
      { kind: "cite", targets: [{ content_item_id: B, rank: 1 }, { content_item_id: A, rank: 3 }] },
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

describe("clipPieces", () => {
  it("cuts marked pieces at an offset so a phrase across a sentence end stays marked on both sides", () => {
    const text = "Staff across 12 sites. Since 1970.";
    const pieces = markPhrases(text, [{ phrase: "sites. Since", tone: "contradicts" }]);
    const [head] = splitLastSentence(text);
    expect(clipPieces(pieces, 0, head.length)).toEqual([{ text: "Staff across 12 " }, { text: "sites. ", mark: "contradicts", detail: undefined }]);
    expect(clipPieces(pieces, head.length, text.length)).toEqual([{ text: "Since", mark: "contradicts", detail: undefined }, { text: " 1970." }]);
    expect(clipPieces(pieces, 0, 0)).toEqual([]);
    expect(clipPieces(pieces, 0, text.length)).toEqual(pieces);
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

describe("markersForEditing", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const body = `TSI is licensed in all 50 states [${A}]. It has 4,900 staff [${B}; ${A}].`;

  it("numbers markers by the source list's rank and never shows an id", () => {
    const e = markersForEditing(body, [{ content_item_id: B, rank: 1 }, { content_item_id: A, rank: 2 }]);
    expect(e.text).toBe("TSI is licensed in all 50 states [2]. It has 4,900 staff [1, 2].");
    expect(e.text).not.toContain(A);
  });

  it("falls back to first-cited order and restores the markers after an edit", () => {
    const e = markersForEditing(body);
    expect(e.text).toBe("TSI is licensed in all 50 states [1]. It has 4,900 staff [2, 1].");
    const edited = e.text.replace("4,900 staff", "about 5,000 people");
    expect(e.restore(edited)).toBe(`TSI is licensed in all 50 states [${A}]. It has about 5,000 people [${B}; ${A}].`);
  });

  it("readableCitations leaves text without markers alone", () => {
    expect(readableCitations("No sources here [3].")).toBe("No sources here [3].");
    expect(markersForEditing("Plain [3].").restore("Plain [3].")).toBe("Plain [3].");
  });
});

describe("unbackedSentences (AI plan phase 1)", () => {
  it("marks new text and says-nothing reads, and leaves failed reads and changed sources to Checks", async () => {
    const { unbackedSentences } = await import("./citations");
    const out = unbackedSentences([
      { kind: "citation_check", verdict: "amber", claim_text: "We guarantee a 99.99% uptime SLA.", detail: "New text: no source the drafter read shares this sentence's words." },
      { kind: "citation_check", verdict: "amber", claim_text: "TSI runs three data centers.", detail: 'Read as "says nothing" at 0.91 against X.' },
      { kind: "citation_check", verdict: "amber", claim_text: "Access is by role.", detail: "Not checked: the read didn't come back." },
      { kind: "citation_check", verdict: "green", claim_text: "TSI uses MFA.", detail: "Read as supports." },
      { kind: "number_check", verdict: "amber", claim_text: "4,900", detail: "not in registry" },
    ]);
    expect(out.map((o) => o.phrase)).toEqual(["We guarantee a 99.99% uptime SLA", "TSI runs three data centers"]);
  });
});

describe("citationAtoms", () => {
  it("numbers a merged citation in order, whatever order the marker lists its sources", () => {
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
    const split = citationAtoms(ids.map((content_item_id, i) => ({ content_item_id, rank: [6, 1, 3][i] })));
    expect(split(`Words [${ids.join("; ")}].`)).toEqual(["Words ", { raw: `[${ids.join("; ")}]`, label: "1, 3, 6" }, "."]);
  });
});

describe("stripMarkersKeepLines (D-334)", () => {
  const id = "0d047cc8-4ee1-4ea7-9f29-abc4fd92cd65";
  it("takes the markers out and keeps headings, Lead, lists and paragraphs on their own lines", () => {
    const text = `[[style:lead]] TSI protects every account [${id}].\n\n# Access\n\nRole-based access [${id}].\n\n• One\n  • Two [${id}]`;
    expect(stripMarkersKeepLines(text)).toBe("[[style:lead]] TSI protects every account.\n\n# Access\n\nRole-based access.\n\n• One\n  • Two");
    expect(stripMarkers(text)).not.toContain("\n");
  });
});
