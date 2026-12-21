import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { restoreLabels } from "./source-label";

/**
 * `restoreLabels` undoes one damage: a sheet stored "1.10" as the number 1.1. The RFP's true labels are
 * generated here, some of them damaged that way, and the restored labels must be the true ones.
 */

interface Section {
  n: number;
  items: number;
  /** "1.01" … "1.09", then "1.10": a questionnaire's habit. Otherwise "1.1" … "1.12", an outline's. */
  padded: boolean;
  /** A "1.0" heading over the section. */
  zero: boolean;
  /** Which of the padded section's tens ("1.10", "1.20") the sheet stored as numbers. */
  damaged: boolean[];
}

const sections = fc.uniqueArray(
  fc.record({
    n: fc.integer({ min: 1, max: 9 }),
    items: fc.integer({ min: 1, max: 25 }),
    padded: fc.boolean(),
    zero: fc.boolean(),
    damaged: fc.array(fc.boolean(), { minLength: 2, maxLength: 2 }),
  }),
  { selector: (s) => s.n, minLength: 1, maxLength: 5 },
);

function labels(s: Section): { stored: string; truth: string }[] {
  const out = s.zero ? [{ stored: `${s.n}.0`, truth: `${s.n}.0` }] : [];
  for (let i = 1; i <= s.items; i++) {
    const truth = `${s.n}.${s.padded ? String(i).padStart(2, "0") : i}`;
    const damaged = s.padded && i % 10 === 0 && s.damaged[i / 10 - 1];
    out.push({ stored: damaged ? truth.slice(0, -1) : truth, truth });
    // An item's own sub-items are never touched.
    if (i % 4 === 0) out.push({ stored: `${truth}.1`, truth: `${truth}.1` });
  }
  return out;
}

describe("restoreLabels", () => {
  it("gives back every label the RFP wrote, whether a section numbers 2.1 … 2.12 or 1.01 … 1.20", () => {
    fc.assert(
      fc.property(sections, (all) => {
        const rows = all.flatMap(labels);
        const restored = restoreLabels(rows.map((r) => r.stored));
        for (const r of rows) expect(restored.get(r.stored), r.stored).toBe(r.truth);
      }),
      { numRuns: 500 },
    );
  });

  it("never turns two labels into one", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.stringMatching(/^[1-3]\.[0-2]?\d$/), fc.stringMatching(/^\d{1,2}(\.\d{1,2}){0,2}$/)), { maxLength: 30 }), (ls) => {
        const restored = restoreLabels(ls);
        expect(new Set(restored.values()).size).toBe(new Set(ls).size);
      }),
      { numRuns: 500 },
    );
  });
});
