import { describe, expect, it } from "vitest";
import type { EvalRead } from "./judge-eval";
import { JUDGED_LINES, currentValue, lineForTarget, linesMarkdown, ratesAt, readsFromJudgeEval, reportLines, type LabeledRead } from "./policy-lines";

const r = (probability: number, should_act: boolean, line = "decision.gate_judge_accept"): LabeledRead => ({ line, probability, should_act });

describe("policy lines against measured reads (AI plan 2.4)", () => {
  it("every judged line is a number in policy.ts", () => {
    for (const l of JUDGED_LINES) expect(currentValue(l.path), l.path).toEqual(expect.any(Number));
  });

  it("counts wrong and missed acts at a line, above or below", () => {
    const reads = [r(0.95, true), r(0.85, true), r(0.7, true), r(0.82, false), r(0.3, false)];
    expect(ratesAt(reads, 0.8, "above")).toEqual({ line: 0.8, wrong_act: 0.5, missed_act: 1 / 3 });
    // A _min line acts under it: 0.3 and 0.7 act; should_act there means "is incomplete".
    const below = [r(0.3, true), r(0.7, false), r(0.9, false)];
    expect(ratesAt(below, 0.8, "below")).toEqual({ line: 0.8, wrong_act: 0.5, missed_act: 0 });
    expect(ratesAt([r(0.9, true)], 0.8, "above").wrong_act).toBeNull();
  });

  it("suggests the line that keeps wrong acts under the target and misses the fewest", () => {
    const reads = [r(0.95, true), r(0.85, true), r(0.7, true), r(0.82, false), r(0.3, false)];
    const t = lineForTarget(reads, "above", 0, 0.8)!;
    expect(t.line).toBe(0.83);
    expect(t.wrong_act).toBe(0);
    expect(t.missed_act).toBeCloseTo(1 / 3);
    // Nothing can keep a wrong read at 0.99 out.
    expect(lineForTarget([r(0.995, false), r(0.9, true)], "above", 0, 0.8)).toBeNull();
  });

  it("turns judge eval reads into green and red reads for the citation line", () => {
    const read = (expected: EvalRead["expected"], choice: string, probability: number) => ({ id: "x", claim: "c", source_passage: "p", origin: "label", expected, choice, probability, calibrated: true, verdict: null }) as EvalRead;
    const out = readsFromJudgeEval([read("supports", "supports", 0.9), read("says_nothing", "contradicts", 0.85), { ...read("supports", "supports", 0), choice: null, probability: null }]);
    expect(out).toEqual([
      { line: "drafting.citation_check_accept (green)", probability: 0.9, should_act: true },
      { line: "drafting.citation_check_accept (red)", probability: 0, should_act: false },
      { line: "drafting.citation_check_accept (green)", probability: 0, should_act: false },
      { line: "drafting.citation_check_accept (red)", probability: 0.85, should_act: false },
    ]);
    const green = reportLines(out, 0.02).find((x) => x.key === "drafting.citation_check_accept (green)")!;
    expect(green.current).toBe(0.8);
    expect(green.at_current).toEqual({ line: 0.8, wrong_act: 0, missed_act: 0 });
  });

  it("writes measured lines as a table and lists the rest", () => {
    const md = linesMarkdown(reportLines([r(0.9, true), r(0.5, false)], 0.02), { target: 0.02, sources: ["reads.jsonl (2 reads)"], generated_at: "2026-09-25T12:00:00.000Z" });
    expect(md).toContain("| `decision.gate_judge_accept` | takes the fact checker's read of a mandatory gate | 2 (1 should act) | 0.8 | 0% | 0% |");
    expect(md).toContain("- `intake.triage_accept` at 0.8");
    expect(md).toContain("Read from: reads.jsonl (2 reads).");
  });
});
