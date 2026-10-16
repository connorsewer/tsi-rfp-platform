import { describe, expect, it } from "vitest";
import { docToMd, hasFormatting, mdToDoc, parseBlocks, parseInline, plainText, snippetText, spansToMd } from "./rich";

const roundTrip = (md: string) => docToMd(mdToDoc(md));

describe("parseInline", () => {
  it("reads bold, italic and both, and leaves stray stars alone", () => {
    expect(parseInline("TSI is **SOC 2** certified, *audited yearly*.")).toEqual([
      { text: "TSI is " },
      { text: "SOC 2", bold: true },
      { text: " certified, " },
      { text: "audited yearly", italic: true },
      { text: "." },
    ]);
    expect(parseInline("***Always***")).toEqual([{ text: "Always", bold: true, italic: true }]);
    expect(parseInline("**a *b* c**")).toEqual([{ text: "a ", bold: true }, { text: "b", bold: true, italic: true }, { text: " c", bold: true }]);
    for (const s of ["5 * 3 = 15", "* required", "rate*s", "** not bold **", "a*b*c"]) expect(parseInline(s)).toEqual([{ text: s }]);
  });

  it("never spans a line", () => {
    expect(plainText("**one\ntwo**")).toBe("**one\ntwo**");
  });
});

describe("parseBlocks", () => {
  it("reads the import's bullets, numbers and nesting, and keeps single newlines inside a paragraph", () => {
    const blocks = parseBlocks("Intro line\nsecond line\n• One\n  • One a\n• Two\n\n1. First\n2. Second\n\nEnd");
    expect(blocks).toEqual([
      { type: "p", text: "Intro line\nsecond line" },
      { type: "list", ordered: false, start: 1, items: [{ text: "One", children: [{ type: "list", ordered: false, start: 1, items: [{ text: "One a", children: [] }] }] }, { text: "Two", children: [] }] },
      { type: "list", ordered: true, start: 1, items: [{ text: "First", children: [] }, { text: "Second", children: [] }] },
      { type: "p", text: "End" },
    ]);
    expect(parseBlocks("-5% on renewal")).toEqual([{ type: "p", text: "-5% on renewal" }]);
  });
});

describe("the editor round trip", () => {
  it("gives back the same text for what the import writes and what the editor writes", () => {
    for (const md of [
      "Plain answer.",
      "Line one\nLine two\n\nNext paragraph.",
      "Intro\n• One\n  • One a\n• Two\nAfter the list",
      "1. First\n2. Second **bold** and *italic*",
      "Tier | Price\nGold | $10\n\nSee [image 2] above.",
      "TSI is SOC 2 Type II certified [0b8c9d4e-1f2a-4b3c-9d8e-7f6a5b4c3d2e; 1b8c9d4e-1f2a-4b3c-9d8e-7f6a5b4c3d2e].",
      "***Both*** then **bold**.",
    ])
      expect(roundTrip(md)).toBe(md);
  });

  it("writes bullets the import's way and moves spaces outside the marks", () => {
    expect(roundTrip("- dash item\n- another")).toBe("• dash item\n• another");
    expect(spansToMd([{ text: "Price " }, { text: " is firm ", bold: true }, { text: "." }])).toBe("Price  **is firm** .");
  });

  it("keeps citation markers whole as atoms", () => {
    const marker = "[0b8c9d4e-1f2a-4b3c-9d8e-7f6a5b4c3d2e]";
    const doc = mdToDoc(`Certified ${marker}.`, (t) => t.split(/(\[[0-9a-f-]{36}\])/).map((p) => (p === marker ? { raw: p, label: "1" } : p)));
    expect(doc.content![0].content!.map((n) => n.type)).toEqual(["text", "citation", "text"]);
    expect(docToMd(doc)).toBe(`Certified ${marker}.`);
  });
});

describe("plainText", () => {
  it("drops the marks and keeps bullets and numbers", () => {
    expect(plainText("**4,900** employees\n• *Onshore*")).toBe("4,900 employees\n• Onshore");
    expect(hasFormatting("Nothing here")).toBe(false);
    expect(hasFormatting("• A bullet")).toBe(true);
  });
});

describe("snippetText", () => {
  it("drops whole and half-cut marks and list bullets, and keeps real stars", () => {
    expect(snippetText("TSI has **4,900** staff\n• *Onshore* teams")).toBe("TSI has 4,900 staff Onshore teams");
    expect(snippetText("certified yearly** and *audited")).toBe("certified yearly and audited");
    expect(snippetText("5 * 3 = 15, rate*s, * required")).toBe("5 * 3 = 15, rate*s, * required");
  });
});

describe("a graphic in an answer (D-233)", () => {
  const F = "[[figure:aaaaaaaa-0000-4000-8000-000000000001]]";
  it("is its own block, which the editor keeps whole and the plain words leave out", () => {
    const md = `First.\n\n${F}\n\n• a\n• b\n\n${F.replace("01]]", "02]]")}`;
    expect(parseBlocks(md).map((b) => b.type)).toEqual(["p", "figure", "list", "figure"]);
    expect(docToMd(mdToDoc(md, undefined, true))).toBe(md);
    expect(mdToDoc(md, undefined, true).content?.[1]).toEqual({ type: "figure", attrs: { id: "aaaaaaaa-0000-4000-8000-000000000001" } });
    // Library text has no figures: the line stays words.
    expect(mdToDoc(md).content?.[1].type).toBe("paragraph");
    expect(plainText(md)).toBe("First.\n\n• a\n• b");
  });
});
