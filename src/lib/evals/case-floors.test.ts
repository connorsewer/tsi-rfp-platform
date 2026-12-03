import { describe, expect, it } from "vitest";
import { CaseFloorsSchema, countsDiffer, currentFloors, marginOf, measuredFloors, ratchet, remeasured, unexplainedLowerings, withCaseFloors, type CaseCounts } from "./case-floors";

// A case shaped like Oregon: 34 labels, so one label is 1/34 of recall (about 3 points).
const counts: CaseCounts = { all: 34, mandatory: 7, forms: 0, exact: 34, rows: 32 };
const of34 = (n: number) => n / 34;

describe("a real bid's own floors (D-526)", () => {
  it("sits one label under the lowest recording when three recordings agree", () => {
    const c = measuredFloors([{ recall: of34(32) }, { recall: of34(32) }, { recall: of34(32) }], counts, "2026-11-16");
    expect(c.spread.recall).toBe(0);
    expect(marginOf(c.counts, c.spread, "recall")).toBeCloseTo(1 / 34);
    // Never above 31/34, so a re-recording one label lower still meets it.
    expect(currentFloors(c).recall).toBeLessThanOrEqual(of34(31));
    expect(currentFloors(c).recall).toBeGreaterThan(of34(31) - 0.0002);
  });

  it("takes the spread as the margin when recordings differ by more than one label", () => {
    const c = measuredFloors([{ recall: of34(32) }, { recall: of34(29) }, { recall: of34(31) }], counts, "2026-11-16");
    expect(c.spread.recall).toBeCloseTo(of34(3), 3);
    // Lowest (29) less a margin of 3 labels.
    expect(currentFloors(c).recall).toBeCloseTo(of34(26), 3);
  });

  it("gives no floor to a metric with nothing counted, or one a recording could not score", () => {
    const c = measuredFloors([{ recall: 1, form_recall: null }, { recall: 1, form_recall: null }], counts, "d");
    expect(currentFloors(c).form_recall).toBeUndefined();
    expect(marginOf(counts, {}, "form_recall")).toBeNull();
  });

  it("raises a floor only when a run beats it by more than its margin, and never lowers it", () => {
    const c = measuredFloors([{ recall: of34(32) }], counts, "d1");
    const floor = currentFloors(c).recall!;
    // The same score again, or a label lower: nothing moves.
    expect(ratchet(c, { recall: of34(32) }, "d2")).toBe(c);
    expect(ratchet(c, { recall: of34(31) }, "d2")).toBe(c);
    // A label lower than the floor itself: still nothing moves; the gate, not the ratchet, fails it.
    expect(ratchet(c, { recall: of34(28) }, "d2")).toBe(c);
    // Two labels better than the measured score: up to the run less one label.
    const up = ratchet(c, { recall: of34(34) }, "d2");
    expect(up.history).toHaveLength(2);
    expect(currentFloors(up).recall).toBeGreaterThan(floor);
    expect(currentFloors(up).recall).toBeLessThanOrEqual(of34(33));
    expect(currentFloors(up).at).toBe("d2");
    expect(unexplainedLowerings(up)).toEqual([]);
  });

  it("names every entry that lowers a floor without a written reason", () => {
    const base = { counts, spread: {}, history: [{ at: "d1", recall: 0.9, precision: 0.8 }] };
    expect(unexplainedLowerings(CaseFloorsSchema.parse({ ...base, history: [...base.history, { at: "d2", recall: 0.85, precision: 0.8 }] }))).toEqual([{ metric: "recall", at: "d2", from: 0.9, to: 0.85 }]);
    expect(unexplainedLowerings(CaseFloorsSchema.parse({ ...base, history: [...base.history, { at: "d2", recall: 0.85, precision: 0.8, lowered_because: "Two labels were wrong and were fixed in labels.json." }] }))).toEqual([]);
    // A lowering hidden by a later rise is still found.
    expect(unexplainedLowerings(CaseFloorsSchema.parse({ ...base, history: [...base.history, { at: "d2", recall: 0.85, precision: 0.8 }, { at: "d3", recall: 0.95, precision: 0.8 }] }))).toHaveLength(1);
  });

  it("reads later entries against an accepted lowering, so the ratchet's raise after one passes", () => {
    const c = CaseFloorsSchema.parse({ counts, spread: {}, history: [{ at: "d1", recall: 0.91 }, { at: "d2", recall: 0.8, lowered_because: "Labels fixed." }] });
    const up = ratchet(c, { recall: 0.89 }, "d3");
    expect(up.history).toHaveLength(3);
    expect(currentFloors(up).recall).toBeLessThan(0.91);
    expect(unexplainedLowerings(up)).toEqual([]);
  });

  it("names a floor dropped from the newest entry with no reason", () => {
    const c = CaseFloorsSchema.parse({ counts, spread: {}, history: [{ at: "d1", recall: 0.9, precision: 0.8 }, { at: "d2", recall: 0.9 }] });
    expect(unexplainedLowerings(c)).toEqual([{ metric: "precision", at: "d2", from: 0.8, to: null }]);
  });

  it("measuring again checks the whole history the gate reads, and writes the reason when one is given", () => {
    // Floors in force are .85 after an accepted lowering from .95; a new measure at .9 lowers nothing the gate holds.
    const before = CaseFloorsSchema.parse({ counts, spread: {}, history: [{ at: "d1", recall: 0.95 }, { at: "d2", recall: 0.85, lowered_because: "Labels fixed." }] });
    const at = (recall: number) => ({ counts, spread: {}, history: [{ at: "d3", recall }] });
    expect(remeasured(before, at(0.9), undefined)).toMatchObject({ ok: true });
    expect(remeasured(before, at(0.8), undefined)).toEqual({ ok: false, lowered: ["recall"] });
    const given = remeasured(before, at(0.8), "A harder second file was added to the case.");
    expect(given.ok && currentFloors(given.floors)).toMatchObject({ recall: 0.8, lowered_because: "A harder second file was added to the case." });
    expect(given.ok && unexplainedLowerings(given.floors)).toEqual([]);
  });

  it("says when the case's labels no longer match the counts its floors were set on", () => {
    expect(countsDiffer(counts, { all: 34, mandatory: 7, forms: 0, exact: 34 })).toEqual([]);
    expect(countsDiffer(counts, { all: 35, mandatory: 7, forms: 0, exact: 34 })).toEqual(["all 34 -> 35"]);
  });
});

describe("writing floors.json (D-526)", () => {
  const raw = '{\n  "extraction": { "recall": 0.9 },\n  "judge": { "agreement": 0.8 }\n}\n';
  const c = measuredFloors([{ recall: 32 / 34 }], counts, "d1");
  it("places the cases after the shared extraction floors and keeps every other line", () => {
    const once = withCaseFloors(raw, { oregon: c });
    expect(JSON.parse(once).extraction_cases.oregon).toEqual(c);
    expect(once).toContain('  "extraction": { "recall": 0.9 },\n  "extraction_cases": {');
    expect(once).toContain('  "judge": { "agreement": 0.8 }\n}');
  });
  it("is not thrown by braces inside a note", () => {
    const noted = { ...c, history: [...c.history, { at: "d2", recall: 0.5, lowered_because: "Two labels read {x} and }} were wrong." }] };
    const once = withCaseFloors(raw, { oregon: noted });
    const twice = withCaseFloors(once, { oregon: noted });
    expect(JSON.parse(twice).extraction_cases.oregon).toEqual(noted);
    expect(JSON.parse(twice).judge).toEqual({ agreement: 0.8 });
  });

  it("replaces them in place the second time", () => {
    const up = ratchet(c, { recall: 1 }, "d2");
    const twice = withCaseFloors(withCaseFloors(raw, { oregon: c }), { oregon: up });
    expect(JSON.parse(twice).extraction_cases.oregon.history).toHaveLength(2);
    expect(twice.match(/extraction_cases/g)).toHaveLength(1);
  });
});
