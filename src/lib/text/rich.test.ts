import { describe, expect, it } from "vitest";
import { docToMd, hasFormatting, headingOf, mdToDoc, parseBlocks, parseInline, plainText, snippetText, spansToMd } from "./rich";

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
  it("reads the import's bullets, numbers and nesting, and makes each line its own paragraph (D-280)", () => {
    const blocks = parseBlocks("Intro line\nsecond line\n• One\n  • One a\n• Two\n\n1. First\n2. Second\n\nEnd");
    expect(blocks).toEqual([
      { type: "p", text: "Intro line" },
      { type: "p", text: "second line" },
      { type: "list", ordered: false, start: 1, items: [{ text: "One", children: [{ type: "list", ordered: false, start: 1, items: [{ text: "One a", children: [] }] }] }, { text: "Two", children: [] }] },
      { type: "list", ordered: true, start: 1, items: [{ text: "First", children: [] }, { text: "Second", children: [] }] },
      { type: "p", text: "End" },
    ]);
    expect(parseBlocks("-5% on renewal")).toEqual([{ type: "p", text: "-5% on renewal" }]);
    // An imported Word table's rows stay one block, for the Library to draw as a table.
    expect(parseBlocks("Fees\nTier | Price\nGold | $10\nSee above.")).toEqual([
      { type: "p", text: "Fees" },
      { type: "p", text: "Tier | Price\nGold | $10" },
      { type: "p", text: "See above." },
    ]);
  });
});

describe("the editor round trip", () => {
  it("gives back the same text for what the import writes and what the editor writes", () => {
    for (const md of [
      "Plain answer.",
      "Line one\n\nLine two\n\nNext paragraph.",
      "Intro\n• One\n  • One a\n• Two\nAfter the list",
      "1. First\n2. Second **bold** and *italic*",
      "Tier | Price\nGold | $10\n\nSee [image 2] above.",
      "TSI is SOC 2 Type II certified [0b8c9d4e-1f2a-4b3c-9d8e-7f6a5b4c3d2e; 1b8c9d4e-1f2a-4b3c-9d8e-7f6a5b4c3d2e].",
      "***Both*** then **bold**.",
    ])
      expect(roundTrip(md)).toBe(md);
    // D-280: a line the import joined with a single newline is a paragraph of its own once edited.
    expect(roundTrip("Line one\nLine two")).toBe("Line one\n\nLine two");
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

describe("headings inside an answer (D-276)", () => {
  const md = "# Qualifications and Expertise\n\n## Healthcare Leadership Biographies\n\n**Angela Armstrong**\nTSI’s Angela Armstrong leads.";
  it("reads '# ' and '## ' lines as headings, deeper marks as the smaller one, and leaves other #s as words", () => {
    expect(parseBlocks(md).map((b) => (b.type === "heading" ? `h${b.level}:${b.text}` : b.type))).toEqual(["h1:Qualifications and Expertise", "h2:Healthcare Leadership Biographies", "p", "p"]);
    expect(headingOf("### Deeper")).toEqual({ type: "heading", level: 2, text: "Deeper" });
    expect(headingOf("#1 in the market")).toBeNull();
    expect(headingOf("# ")).toBeNull();
    expect(headingOf("Line with # inside")).toBeNull();
    expect(headingOf("#1 ranked")).toBeNull();
    expect(headingOf("# of FTEs: 40")).toBeNull();
    expect(plainText("# of FTEs: 40")).toBe("# of FTEs: 40");
    expect(headingOf("# 40 staff on the account")).toBeNull();
    expect(headingOf("# 1,200")).toBeNull();
    expect(headingOf("## 3. Staffing Plan")).toEqual({ type: "heading", level: 2, text: "3. Staffing Plan" });
    expect(parseBlocks("Staff: # of FTEs is 40.").map((b) => b.type)).toEqual(["p"]);
    // A heading line ends the paragraph above it even with no blank line between.
    expect(parseBlocks("Intro.\n# Title\nBody.").map((b) => b.type)).toEqual(["p", "heading", "p"]);
    expect(hasFormatting("# Title")).toBe(true);
  });

  it("goes through the editor and back unchanged, and the plain words drop the marks", () => {
    const doc = mdToDoc(md);
    expect(doc.content?.[0]).toMatchObject({ type: "heading", attrs: { level: 1 } });
    // D-280: the line under the name is a paragraph of its own, so it comes back after a blank line.
    expect(docToMd(doc)).toBe(md.replace("**\nTSI", "**\n\nTSI"));
    expect(docToMd({ type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "One" }, { type: "hardBreak" }, { type: "text", text: "line" }] }] })).toBe("## One line");
    expect(plainText(md)).toBe("Qualifications and Expertise\n\nHealthcare Leadership Biographies\n\nAngela Armstrong\nTSI’s Angela Armstrong leads.");
  });
});
