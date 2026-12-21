import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sameKey } from "./requirements";
import { rowWords } from "./row-words";

/**
 * D-571: a row read from several passages keeps each item the file numbered on its own line, number kept,
 * so a writer can point to "(ii)". The same row read before the line breaks must still be the same row.
 */

const LEADS = ["The Contractor shall comply with the following provisions:", "Describe how your firm will meet each of these duties.", "The following terms apply to every account placed"];
const CLAUSES = [
  "maintain a written code of business ethics and conduct for all staff",
  "report each complaint to the program manager within five business days",
  "keep every record of a placed account for seven years after it closes",
  "train each collector on the fair debt collection rules before they start",
  "send a monthly report of recoveries by placement and by age of account",
];
const MARKS = {
  roman: ["(i)", "(ii)", "(iii)", "(iv)", "(v)", "(vi)"],
  letter: ["(a)", "(b)", "(c)", "(d)", "(e)", "(f)"],
  number: ["1.", "2.", "3.", "4.", "5.", "6."],
  paren: ["a)", "b)", "c)", "d)", "e)", "f)"],
};

const passage = (text: string, shape = "paragraph", body_start = 0) => ({ text, body_start, shape });

const row = fc.record({
  lead: fc.constantFrom(...LEADS),
  marks: fc.constantFrom(...Object.values(MARKS)),
  items: fc.array(fc.record({ clause: fc.integer({ min: 0, max: CLAUSES.length - 1 }), runsOn: fc.boolean(), end: fc.constantFrom(";", ".", "; and") }), { minLength: 1, maxLength: 6 }),
});

describe("rowWords with numbered items (D-571)", () => {
  it("starts each numbered item on its own line with its number, and stays the same row as the one-line read", () => {
    fc.assert(
      fc.property(row, ({ lead, marks, items }) => {
        const ps = [passage(lead)];
        const lines = [lead];
        items.forEach(({ clause, runsOn, end }, i) => {
          const words = CLAUSES[clause];
          // A long item the file broke over two passages: the second carries no number of its own.
          const [first, rest] = runsOn ? [words.slice(0, words.lastIndexOf(" ")), words.slice(words.lastIndexOf(" ") + 1)] : [words, ""];
          ps.push(passage(`${marks[i]} ${first}${runsOn ? "" : end}`, "list_item", marks[i].length + 1));
          if (runsOn) ps.push(passage(`${rest}${end}`));
          lines.push(`${marks[i]} ${words}${end}`);
        });
        const out = rowWords(ps);
        expect(out.split("\n")).toEqual(lines);
        expect(sameKey(out)).toBe(sameKey(lines.join(" ")));
      }),
      { numRuns: 300 },
    );
  });
});
