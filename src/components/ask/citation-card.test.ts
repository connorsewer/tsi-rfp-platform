import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Inline } from "@/lib/ask/markdown";
import type { Source } from "@/lib/ask/sources";
import { claimsOf } from "./answer";
import { CitationCard } from "./inline-citation";

// B4 touch (section 3b): a pill's card, the claims a pill lights, and the review's conditions on both.

type Shown = Exclude<Source, { kind: "missing" }>;
const q: Shown = { kind: "question", label: "Question 4.2", detail: "SGI RFP 26-26", quote: "Describe your call recording.", href: "/rfps/r1/drafting?requirement=q1" };
const e: Shown = { kind: "entry", label: "Call recording", detail: "Library", quote: "Calls are kept for 90 days.", ev: "item:e1" };
const f: Shown = { kind: "fact", label: "Retention", quote: "90 days" };
const card = (sources: Shown[], start: number) => renderToStaticMarkup(createElement(CitationCard, { sources, start }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const answer = readFileSync("src/components/ask/answer.tsx", "utf8");
const pill = readFileSync("src/components/evidence/cite-pill.tsx", "utf8");
const footer = readFileSync("src/components/ask/sources.tsx", "utf8");

describe("a citation's card", () => {
  it("shows one source's label, detail and quote from the turn's sources, with no index for a source alone", () => {
    const one = card([q], 0);
    expect(text(one)).toBe("Question 4.2 SGI RFP 26-26 “Describe your call recording.”");
    expect(one).not.toContain("of 1");
    expect(one).not.toContain("<button");
  });

  it("opens a claim's sources at the pill pointed at, and hides the step past either end", () => {
    const first = card([q, e, f], 0);
    expect(text(first)).toMatch(/^1 of 3 Question 4\.2/);
    expect(first).toMatch(/aria-label="Previous source" class="[^"]*invisible/);
    expect(first).not.toMatch(/aria-label="Next source" class="[^"]*invisible/);
    const last = card([q, e, f], 2);
    expect(text(last)).toMatch(/^3 of 3 Retention “90 days”$/);
    expect(last).toMatch(/aria-label="Next source" class="[^"]*invisible/);
    expect(last).not.toMatch(/aria-label="Previous source" class="[^"]*invisible/);
  });

  it("never wraps and never reads anything to draw itself", () => {
    const src = readFileSync("src/components/ask/inline-citation.tsx", "utf8");
    expect(src).not.toMatch(/fetch\(|% sources\.length|from "embla/);
  });

  it("keeps focus in the card when the step pressed hides at an end", () => {
    const src = readFileSync("src/components/ask/inline-citation.tsx", "utf8");
    expect(src).toMatch(/if \(to === 0\) next\.current\?\.focus\(\);\s+else if \(to === sources\.length - 1\) prev\.current\?\.focus\(\);/);
  });

  it("keeps the pill's spoken words where the card replaces the tooltip, and says where a pill is in its claim (C1)", () => {
    // The tip is still the pill's description when a card is given; the card is only what the eye sees.
    expect(pill).toMatch(/aria-describedby=\{words\.length \? id : undefined\}/);
    expect(pill.indexOf("if (card)")).toBeLessThan(pill.indexOf("if (!words.length) return pill;"));
    expect(answer).toMatch(/const place = shown\.length > 1 \? `\$\{name\}, \$\{at \+ 1\} of \$\{shown\.length\}` : name;/);
    expect(answer).toMatch(/tip=\{\{ title: source\.label, detail: source\.detail, quote: source\.quote \}\}\s+card=/);
  });

  it("lights its claim on pointing and on focus, and so does a sources row (C3, R7)", () => {
    expect(pill).toMatch(/onFocus=\{onPoint && \(\(\) => onPoint\(true\)\)\}/);
    expect(answer).toMatch(/onPoint=\{claim \? \(on\) => claim\.current\?\.toggleAttribute\("data-lit", on\) : undefined\}/);
    expect(footer).toMatch(/onPointerEnter=\{light\(true\)\} onPointerLeave=\{light\(false\)\} onFocus=\{light\(true\)\} onBlur=\{light\(false\)\}/);
  });
});

describe("the claims an answer's pills light", () => {
  const t = (v: string): Inline => ({ t: "text", v });
  const cite = (...ids: string[]): Inline => ({ t: "cite", ids });
  const said = (pieces: Inline[]) =>
    claimsOf(pieces).map((c) => [
      c.pieces
        .map((p) => (p.t === "text" ? p.v : p.t === "cite" ? `[${p.ids.join(",")}]` : p.t === "strong" ? `**${(p.c[0] as { v: string }).v}**` : p.t))
        .join(""),
      c.ids?.join(",") ?? null,
    ]);

  it("runs from the sentence before up to the pill", () => {
    expect(said([t("Calls are kept. Recordings are encrypted "), cite("a"), t(". Nothing else.")])).toEqual([
      ["Calls are kept. ", null],
      ["Recordings are encrypted [a]", "a"],
      [". Nothing else.", null],
    ]);
  });

  it("starts after the pill before it, and keeps bold words in the claim", () => {
    expect(said([t("The owner is "), { t: "strong", c: [t("Neil")] }, t(" "), cite("a"), t(", and the due day is Oct 20 "), cite("b", "c")])).toEqual([
      ["The owner is **Neil** [a]", "a"],
      [", and the due day is Oct 20 [b,c]", "b,c"],
    ]);
  });

  it("joins a pill with only space before it to the claim before", () => {
    expect(said([t("Kept 90 days "), cite("a"), t(" "), cite("b")])).toEqual([["Kept 90 days [a] [b]", "a,b"]]);
  });

  it("gives a pill after a sentence's stop that sentence, as the manual writes it, and one with no space before it too", () => {
    expect(said([t("Calls are kept. "), cite("a"), t(" Recordings are encrypted. "), cite("b")])).toEqual([
      ["Calls are kept. [a]", "a"],
      [" Recordings are encrypted. [b]", "b"],
    ]);
    expect(said([t("Done. Calls are kept.\n"), cite("a")])).toEqual([
      ["Done. ", null],
      ["Calls are kept.\n[a]", "a"],
    ]);
    expect(said([t("Calls are kept."), cite("a"), t(" Nothing else.")])).toEqual([
      ["Calls are kept.[a]", "a"],
      [" Nothing else.", null],
    ]);
  });

  it("runs on past a colon into the words it introduces", () => {
    expect(said([t("Done. It covers all three: calls are kept "), cite("a")])).toEqual([
      ["Done. ", null],
      ["It covers all three: calls are kept [a]", "a"],
    ]);
  });

  it("ends a claim at a sentence end even when bold words follow", () => {
    expect(said([t("Done. "), { t: "strong", c: [t("Next")] }, t(" is due "), cite("a")])).toEqual([
      ["Done. ", null],
      ["**Next** is due [a]", "a"],
    ]);
  });
});
