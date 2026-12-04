import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plainMissing } from "./missing";

/**
 * A missing addendum keeps the numbers the reader named, and only those: an RFP number or a year after them
 * ("Addendum 1 to 2027-ITN-0008", "Addendum 1, 2027 RFP") is never read as more addenda.
 */

const small = fc.integer({ min: 1, max: 12 });

/** The words naming the addenda, and the numbers they name. */
const named = fc.oneof(
  small.map((n) => ({ words: `Addendum ${n}`, numbers: [n] })),
  small.map((n) => ({ words: `Addendum No. ${n}`, numbers: [n] })),
  fc.tuple(small, small).filter(([a, b]) => a !== b).map(([a, b]) => ({ words: `Addenda ${a} and ${b}`, numbers: [a, b] })),
  fc
    .tuple(small, fc.integer({ min: 1, max: 9 }), fc.constantFrom("-", "–", " through ", " to "))
    .map(([a, span, dash]) => ({ words: `Addenda ${a}${dash}${a + span}`, numbers: Array.from({ length: span + 1 }, (_, i) => a + i) })),
);

/** What may follow: nothing, plain words, or a long number that belongs to the RFP. */
const after = fc.oneof(
  fc.constant(""),
  fc.constant(" referenced but not included"),
  fc.tuple(fc.integer({ min: 2019, max: 2031 }), fc.constantFrom("ITN", "RFP", "IFB"), fc.integer({ min: 1, max: 9999 })).map(([y, k, n]) => ` to ${y}-${k}-${String(n).padStart(4, "0")} referenced but not included`),
  fc.integer({ min: 2019, max: 2031 }).map((y) => `, ${y} RFP for billing services`),
  fc.integer({ min: 100, max: 99999 }).map((n) => ` to Solicitation ${n}`),
);

const numbersIn = (line: string) => [.../\bAddend(?:um|a) ([\d, and]+)/.exec(line)![1].matchAll(/\d+/g)].map((m) => Number(m[0]));

describe("plainMissing for addenda", () => {
  it("names exactly the addenda the item names, whatever follows them", () => {
    fc.assert(
      fc.property(named, after, ({ words, numbers }, tail) => {
        const plain = plainMissing(`${words}${tail}`);
        expect(plain, `${words}${tail}`).not.toBeNull();
        expect(numbersIn(plain!.line), `${words}${tail}`).toEqual([...new Set(numbers)].sort((x, y) => x - y));
      }),
      { numRuns: 500 },
    );
  });
});
