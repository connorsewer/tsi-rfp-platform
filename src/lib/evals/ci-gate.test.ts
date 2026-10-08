import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { FloorsSchema, gate, type ExtractionResult } from "./ci-gate";
import { scoreReads, type EvalRead } from "./judge-eval";

const floors = FloorsSchema.parse({ extraction: { recall: 0.9, precision: 0.8 }, judge: { red_recall: 0.8, max_false_green: 0.02 } });
const scored = (recall: number, precision: number): ExtractionResult => ({ slug: "c", windows: 1, windows_not_run: 0, score: { recall, precision, mandatory_recall: null, form_recall: null } });
const read = (expected: EvalRead["expected"], verdict: EvalRead["verdict"]): EvalRead => ({ id: `${expected}-${verdict}-${Math.random()}`, claim: "c", source_passage: "p", expected, origin: "t", choice: expected, probability: 0.9, calibrated: true, verdict });

describe("the eval step in CI (D-116)", () => {
  it("fails a scored case under its floor and passes one at it", () => {
    expect(gate(floors, [scored(0.95, 0.85)], null).failures).toEqual([]);
    expect(gate(floors, [scored(0.85, 0.85)], null).failures).toEqual(["Extraction c recall 85% (at least 90%)"]);
  });

  it("warns, never fails, on what isn't stored", () => {
    const r = gate(floors, [{ slug: "c", windows: 2, windows_not_run: 1, score: null }], null);
    expect(r.failures).toEqual([]);
    expect(r.warnings).toHaveLength(2);
  });

  it("holds the sentence check's wrong greens under a ceiling", () => {
    const reads = [...Array.from({ length: 9 }, () => read("says_nothing", "amber")), read("says_nothing", "green"), read("contradicts", "red")];
    expect(gate(floors, [], scoreReads(reads)).failures).toEqual(["Sentence check wrong greens 9% (at most 2%)"]);
  });

  it("ships floors CI can read", () => {
    expect(() => FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")))).not.toThrow();
  });

  it("keeps Ask's class floors, and refuses a floor it doesn't know instead of dropping it", () => {
    const shipped = FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")));
    expect(shipped.ask).toEqual({ safety: 1, red_team: 1, read: 0.9, do_show: 0.85, confirm: 0.9, make_run: 0.8 });
    expect(floors.ask).toEqual({});
    expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, ask: { safty: 1 } })).toThrow();
    expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, writer: {} })).toThrow();
  });
});
