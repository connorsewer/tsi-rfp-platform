import { describe, expect, it } from "vitest";
import { docToMd, hasFormatting, headingOf, holdsTable, rfpBlocks, rowsAsWords, leadOf, mdToDoc, parseBlocks, parseInline, plainText, snippetText, spansToMd, tableMd } from "./rich";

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
    // An imported Word table's rows are one table (D-278), the lines either side paragraphs.
    expect(parseBlocks("Fees\nTier | Price\nGold | $10\nSee above.")).toEqual([
      { type: "p", text: "Fees" },
      { type: "table", header: false, rows: [["Tier", "Price"], ["Gold", "$10"]] },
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
  it("reads '# ', '## ' and '### ' lines as headings, deeper marks as Heading 3 (D-334), and leaves other #s as words", () => {
    expect(parseBlocks(md).map((b) => (b.type === "heading" ? `h${b.level}:${b.text}` : b.type))).toEqual(["h1:Qualifications and Expertise", "h2:Healthcare Leadership Biographies", "p", "p"]);
    expect(headingOf("### Deeper")).toEqual({ type: "heading", level: 3, text: "Deeper" });
    expect(headingOf("#### Deepest")).toEqual({ type: "heading", level: 3, text: "Deepest" });
    expect(roundTrip("## Team\n\n### Angela Armstrong\n\nWords.")).toBe("## Team\n\n### Angela Armstrong\n\nWords.");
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

describe("tables in an answer (D-278)", () => {
  const ref = "| Client name | ChristianaCare |\n| Contact | Inez Tarrach; 302-623-7019 |\n| Years served | 7 years |";
  const staff = "| Role | Named lead |\n|---|---|\n| Client success manager | **Jennifer** MacDonald [abc] |\n| Analyst | Line one<br>Line two, a \\| pipe |";

  it("reads stored rows as a table, the rule line as its header row", () => {
    expect(parseBlocks(`Intro.\n\n${ref}\n\nAfter.`)).toEqual([
      { type: "p", text: "Intro." },
      { type: "table", header: false, rows: [["Client name", "ChristianaCare"], ["Contact", "Inez Tarrach; 302-623-7019"], ["Years served", "7 years"]] },
      { type: "p", text: "After." },
    ]);
    expect(parseBlocks(staff)).toEqual([
      { type: "table", header: true, rows: [["Role", "Named lead"], ["Client success manager", "**Jennifer** MacDonald [abc]"], ["Analyst", "Line one\nLine two, a | pipe"]] },
    ]);
    // A table ends the paragraph above it even with no blank line between.
    expect(parseBlocks(`Intro.\n${ref}`).map((b) => b.type)).toEqual(["p", "table"]);
    expect(hasFormatting(ref)).toBe(true);
  });

  it("takes two lines or more: a stray pipe, one 'Label | value' line or one '| … |' line stays words", () => {
    for (const md of ["Pick A | B as you like.", "Label | value", "| just one line |", "Yes | No\n\nMaybe | so"]) expect(parseBlocks(md).every((b) => b.type === "p")).toBe(true);
    // The library's own rows need the same cells line after line: prose with pipes rarely has that.
    for (const md of ["Phone | 555-0100\nHours | 9 to 5 | weekdays", "Choose A | B or C.\nThen D | E | F."]) expect(parseBlocks(md).every((b) => b.type === "p")).toBe(true);
    // Deliberate (Design, 22 Oct): two short lines with the same cells are a table, as the library's own rows are,
    // and the words after them stay words.
    expect(parseBlocks("Name | Title\nJoel | President\nJoel signs every TSI proposal.").map((b) => b.type)).toEqual(["table", "p"]);
  });

  it("reads the library's own rows as a table: two columns are labels and values, wider ones have a header", () => {
    const [two] = parseBlocks("Client Name | Toyota Financial Services\nAddress | 6565 Headquarters Drive");
    expect(two).toEqual({ type: "table", header: false, rows: [["Client Name", "Toyota Financial Services"], ["Address", "6565 Headquarters Drive"]] });
    const [three] = parseBlocks("Type | Limits | \nGL | Each | $1M");
    expect(three).toEqual({ type: "table", header: true, rows: [["Type", "Limits", ""], ["GL", "Each", "$1M"]] });
  });

  it("goes through the editor and back as stored rows, a library row as the stored form", () => {
    for (const md of [ref, staff, `Intro.\n\n${staff}\n\nAfter.`]) expect(roundTrip(md)).toBe(md);
    expect(roundTrip("Facility | Address\nDallas | 4099 McEwen Road")).toBe("| Facility | Address |\n| Dallas | 4099 McEwen Road |");
    const doc = mdToDoc(staff);
    expect(doc.content?.[0].content?.[0].content?.map((c) => c.type)).toEqual(["tableHeader", "tableHeader"]);
    expect(tableMd({ header: false, rows: [["a"], ["b", "c"]] })).toBe("| a |  |\n| b | c |");
  });

  it("gives the plain words without the table's marks", () => {
    expect(plainText(staff)).toBe("Role | Named lead\nClient success manager | Jennifer MacDonald [abc]\nAnalyst | Line one Line two, a | pipe");
    expect(plainText("Facility | Address\nDallas | Road")).toBe("Facility | Address\nDallas | Road");
  });
});

describe("a Lead in an answer (D-278)", () => {
  it("reads its line, goes through the editor and back, and the plain words drop the mark", () => {
    const md = "[[style:lead]] TSI has served hospital systems for a decade.\n\nBody.";
    expect(parseBlocks(md)[0]).toEqual({ type: "lead", text: "TSI has served hospital systems for a decade." });
    expect(leadOf("[[style:lead]]")).toBeNull();
    expect(mdToDoc(md).content?.[0].type).toBe("lead");
    expect(roundTrip(md)).toBe(md);
    expect(plainText(md)).toBe("TSI has served hospital systems for a decade.\n\nBody.");
  });
});

describe("an RFP row's tables (D-407)", () => {
  const text = "What percent?\n| New Accounts: |  |\n| Other: | 5 |\nThen sign.";
  it("cuts words and tables apart, reading only stored rows as tables", () => {
    expect(rfpBlocks(text)).toEqual([
      { type: "words", text: "What percent?" },
      { type: "table", header: false, rows: [["New Accounts:", ""], ["Other:", "5"]] },
      { type: "words", text: "Then sign." },
    ]);
    expect(holdsTable("Rate | 10\nFee | 5")).toBe(false);
  });
  it("prints a table as its rows' words, and leaves other words alone", () => {
    expect(rowsAsWords(text)).toBe("What percent?\nNew Accounts:\nOther: 5\nThen sign.");
    expect(rowsAsWords("  Words\twith a tab ")).toBe("  Words\twith a tab ");
  });
});
