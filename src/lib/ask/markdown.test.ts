import { describe, expect, it } from "vitest";
import { appHref, citesIn, inline, parseAnswer } from "./markdown";

// Ask's text never becomes HTML, an image, or a
// link to another site.

const none = new Set<string>();
const ID = "0b3e4f2a-1111-4222-8333-444455556666";

describe("Ask's markdown", () => {
  it("keeps a tag as words", () => {
    expect(parseAnswer('<img src=x onerror="alert(1)"> and <b>bold</b>')).toEqual([
      { t: "p", c: [{ t: "text", v: '<img src=x onerror="alert(1)"> and <b>bold</b>' }] },
    ]);
  });

  it("never loads an image: its alt text stays (R-22)", () => {
    expect(inline("See ![the chart](https://evil.example/p.png?leak=secret) here", none)).toEqual([{ t: "text", v: "See the chart here" }]);
    expect(inline("![](https://evil.example/p.png)", none)).toEqual([]);
  });

  it("links only to the app's own pages (R-04)", () => {
    expect(inline("[the plan](/rfps/abc/plan?section=3)", none)).toEqual([{ t: "link", href: "/rfps/abc/plan?section=3", c: [{ t: "text", v: "the plan" }] }]);
    expect(inline("[click](https://evil.example/?q=1)", none)).toEqual([{ t: "text", v: "click (https://evil.example/?q=1)" }]);
    expect(inline("[x](//evil.example)", none)).toEqual([{ t: "text", v: "x (//evil.example)" }]);
    expect(inline("[x](javascript:alert(1))", none)[0]).toMatchObject({ t: "text" });
    expect(appHref("/\\evil.example")).toBeNull();
    expect(appHref("/today")).toBe("/today");
  });

  it("leaves a bare address as words", () => {
    expect(inline("Go to https://evil.example now", none)).toEqual([{ t: "text", v: "Go to https://evil.example now" }]);
  });

  it("draws a run of citations as one chip, with only checked ids", () => {
    expect(inline(`Due Friday [[${ID}]][[/rfps/x/plan]][[made-up]].`, new Set([ID, "/rfps/x/plan"]))).toEqual([
      { t: "text", v: "Due Friday " },
      { t: "cite", ids: [ID, "/rfps/x/plan"] },
      { t: "text", v: "." },
    ]);
    expect(inline("Nothing [[made-up]] here", none)).toEqual([{ t: "text", v: "Nothing  here" }]);
  });

  it("draws every marked id for the panel, a record's id in lower case, in the order a reader meets them", () => {
    const upper = ID.toUpperCase();
    expect(inline(`Due Friday [[${upper}]][[/rfps/x/plan]][[made-up]].`, "all")).toEqual([
      { t: "text", v: "Due Friday " },
      { t: "cite", ids: [ID, "/rfps/x/plan", "made-up"] },
      { t: "text", v: "." },
    ]);
    const blocks = parseAnswer(`First [[b]].\n\n- One [[a]]\n- Two **[[c]]** and \`[[not-a-cite]]\` [[b]]`, "all");
    expect(citesIn(blocks)).toEqual(["b", "a", "c", "b"]);
  });

  it("draws an answer's word style as its words, never as a citation (D-653)", () => {
    const md = "Costs fell **[[run:dark-blue]]40 percent[[/run]]** a year.";
    for (const cited of [none, "all"] as const) expect(inline(md, cited)).toEqual([{ t: "text", v: "Costs fell " }, { t: "strong", c: [{ t: "text", v: "40 percent" }] }, { t: "text", v: " a year." }]);
  });

  it("keeps code as code and reads bold and italic", () => {
    expect(inline("Run `**not bold**` then **bold** and _soft_ and snake_case_name", none)).toEqual([
      { t: "text", v: "Run " },
      { t: "code", v: "**not bold**" },
      { t: "text", v: " then " },
      { t: "strong", c: [{ t: "text", v: "bold" }] },
      { t: "text", v: " and " },
      { t: "em", c: [{ t: "text", v: "soft" }] },
      { t: "text", v: " and snake_case_name" },
    ]);
  });

  it("reads paragraphs, headings, lists and code blocks", () => {
    const md = ["## Due dates", "", "Two are close:", "- Pricing, Friday", "- Forms, Monday", "", "1. First", "2) Second", "", "```", "<b>x</b>", "```", "Last line", "wraps here"].join("\n");
    expect(parseAnswer(md)).toEqual([
      { t: "h", c: [{ t: "text", v: "Due dates" }] },
      { t: "p", c: [{ t: "text", v: "Two are close:" }] },
      { t: "ul", items: [[{ t: "text", v: "Pricing, Friday" }], [{ t: "text", v: "Forms, Monday" }]] },
      { t: "ol", items: [[{ t: "text", v: "First" }], [{ t: "text", v: "Second" }]] },
      { t: "pre", v: "<b>x</b>" },
      { t: "p", c: [{ t: "text", v: "Last line wraps here" }] },
    ]);
  });
});
