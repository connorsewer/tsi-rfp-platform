import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CHARACTER_STYLES } from "@/lib/export/styles/offered";
import { headingOf, inlineMarks, parseInline, plainText, RUN_TOKEN, spansToMd, unreadableHeading, type Span } from "./rich";

/**
 * D-653: a word style (Dark blue, Light blue) never changes how bold and italic are stored or read,
 * and its marks never show, whatever a paste, an upload or an AI revise leaves of them.
 */
const WORDS = ["TSI", "cut", "costs", "40%", "in", "2025", "SOC", "2", "🚀", "Go🚀"];
const RUNS = [undefined, ...CHARACTER_STYLES.map((s) => s.id)];
const word = fc.record({
  text: fc.constantFrom(...WORDS),
  bold: fc.boolean(),
  italic: fc.boolean(),
  run: fc.constantFrom(...RUNS),
  after: fc.constantFrom(" ", " ", "\n"),
});
const spansOf = (ws: Array<{ text: string; bold: boolean; italic: boolean; run?: string; after: string }>): Span[] =>
  ws.flatMap((w, i) => {
    const marks = { bold: w.bold, italic: w.italic, ...(w.run ? { run: w.run as Span["run"] } : {}) };
    return i === ws.length - 1 ? [{ text: w.text, ...marks }] : [{ text: w.text, ...marks }, { text: w.after }];
  });
/** Each line's words and their marks; the spaces between words carry none. */
const marked = (spans: Span[]) =>
  spans
    .flatMap((s) => s.text.split("").map((ch) => (ch.trim() ? `${ch}${s.bold ? "b" : ""}${s.italic ? "i" : ""}${s.run ? `:${s.run}` : ""}` : ch)))
    .join("|");
const lines = (md: string) => md.split("\n");

describe("word styles in stored text (D-653)", () => {
  it("stores bold and italic as with no word style, and reads every mark back", () => {
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 12 }), (ws) => {
        const spans = spansOf(ws);
        const md = spansToMd(spans);
        expect(md.replace(RUN_TOKEN, "")).toBe(spansToMd(spans.map(({ run: _, ...s }) => s)));
        expect(marked(lines(md).flatMap((l, i) => [...(i ? [{ text: "\n" }] : []), ...parseInline(l)]))).toBe(marked(spans));
      }),
    );
  });

  it("never shows a mark, whole, broken or cut", () => {
    const piece = fc.constantFrom("words", "🚀", " ", "\n", "**", "*", "[[run:dark-blue]]", "[[run:light-blue]]", "[[run:retired]]", "[[run:]]", "[[/run]]", "[[cite:abc]]");
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 16 }), (parts) => {
        const md = parts.join("");
        for (const line of lines(md)) {
          const shown = parseInline(line).map((s) => s.text).join("");
          expect(shown).not.toMatch(/\[\[\/?run/);
          const im = inlineMarks(line);
          expect(line.split("").filter((_, i) => !im.hidden[i]).join("")).toBe(shown);
        }
        expect(plainText(md)).not.toMatch(/\[\[\/?run/);
      }),
    );
  });

  it.each([
    ["a mark with no partner", "TSI [[run:dark-blue]]cut costs", "TSI cut costs", []],
    ["a close with no open", "TSI cut[[/run]] costs", "TSI cut costs", []],
    ["a pair inside a pair", "[[run:dark-blue]]TSI [[run:light-blue]]cut[[/run]] costs[[/run]]", "TSI cut costs", [["TSI cut", "dark-blue"]]],
    ["a pair across two lines", "[[run:dark-blue]]TSI\ncut[[/run]] costs", "TSI\ncut costs", []],
    ["an id that is not offered", "[[run:retired]]TSI[[/run]] cut", "TSI cut", []],
    ["an empty pair", "TSI [[run:dark-blue]] [[/run]]cut", "TSI  cut", []],
  ])("reads %s as its words only", (_, md, words, styled) => {
    expect(plainText(md)).toBe(words);
    const runs = md.split("\n").flatMap((l) => parseInline(l)).filter((s) => s.run).map((s) => [s.text, s.run]);
    expect(runs).toEqual(styled);
  });
});

describe("a coloured heading (D-653)", () => {
  const title = fc.array(fc.constantFrom("2026", "Pricing", "24/7", "Support", "3.", "Staffing", "Plan", "the", "and", "costs.", "TSI"), { minLength: 1, maxLength: 6 });
  it("is a heading exactly when the same words with no colour are one, and names no mark when it is not", () => {
    fc.assert(
      fc.property(title, fc.nat(), fc.constantFrom(...CHARACTER_STYLES.map((s) => s.id)), (words, at, run) => {
        const plain = words.join(" ");
        const i = at % words.length;
        const coloured = words.map((w, k) => (k === i ? `[[run:${run}]]${w}[[/run]]` : w)).join(" ");
        expect(!!headingOf(`# ${coloured}`)).toBe(!!headingOf(`# ${plain}`));
        expect(unreadableHeading(coloured) ?? "").not.toMatch(/run|\]\]/);
      }),
    );
  });
});
