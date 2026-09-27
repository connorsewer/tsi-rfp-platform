import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { jev_cases, practice_rfps } from "@/lib/domain/schema";
import type { JudgeAnswer, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { policy } from "@/config/policy";
import { DAILY_PER_LINE, captureCases, caseLines, caseProgress, casesFromRead, clearCaseLabel, clipState, labeledCaseReads, lastLabeledCase, nextCase, recordCaseLabel } from "./jev-cases";

const BINDING: JudgeQuestion[] = [{ kind: "noul", id: "binding", question: "Does this draft commit TSI?" }];
const binding = (p: number): JudgeAnswer[] => [{ kind: "noul", id: "binding", probability: p }];
const always = () => 0;
const never = () => 0.99;

const read = (over: Partial<Parameters<typeof captureCases>[1]> = {}): Parameters<typeof captureCases>[1] => ({
  feature: "binding",
  state: { requirement: "State your fee.", draft: `TSI charges ${Math.random()}%.` },
  questions: BINDING,
  answers: binding(policy.drafting.binding_accept.value),
  rfp_id: null,
  jev_model: "jev-1.13.0",
  calibrated: true,
  ...over,
});

describe("Jev cases: which read moves which line", () => {
  it("maps a noul to its line with the question Jev was asked", () => {
    const cases = casesFromRead("binding", { draft: "x" }, BINDING, binding(0.7));
    expect(cases).toEqual([{ line: "drafting.binding_accept", question: "Does this draft commit TSI?", state: { draft: "x" }, probability: 0.7 }]);
  });

  it("takes the probability of the option the line acts on, and asks about that option", () => {
    const q: JudgeQuestion[] = [{ kind: "choice", id: "stale", question: "Is it stale?", options: ["current", "likely_stale"], descriptions: { likely_stale: "it names an old figure" } }];
    const a: JudgeAnswer[] = [{ kind: "choice", id: "stale", choice: "current", probabilities: { current: 0.7, likely_stale: 0.3 } }];
    const [c] = casesFromRead("stale_read", { text: "t" }, q, a);
    expect(c.line).toBe("drafting.stale_read_accept");
    expect(c.probability).toBe(0.3);
    expect(c.question).toBe("Is it stale? Is it: likely stale (it names an old figure)?");
  });

  it("never makes a case of a 'none' choice, and splits a batched read into its own question", () => {
    const q: JudgeQuestion[] = [
      { kind: "choice", id: "q1", question: "Which subject area does RFP question q1 belong to?", options: ["security", "none"] },
      { kind: "choice", id: "q2", question: "Which subject area does RFP question q2 belong to?", options: ["security", "none"] },
    ];
    const a: JudgeAnswer[] = [
      { kind: "choice", id: "q1", choice: "security", probabilities: { security: 0.8, none: 0.2 } },
      { kind: "choice", id: "q2", choice: "none", probabilities: { security: 0.1, none: 0.9 } },
    ];
    const cases = casesFromRead("subject_route", { questions: [{ id: "q1", text: "Describe your SOC 2." }, { id: "q2", text: "Office hours?" }] }, q, a);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ line: "sme.subject_judge_accept", state: { question: "Describe your SOC 2." }, probability: 0.8 });
    expect(cases[0].question).toBe("Which subject area does RFP question belong to? Is it: security?");
  });

  it("gives nothing for a feature no line reads", () => {
    expect(casesFromRead("selfcheck", {}, BINDING, binding(0.5))).toEqual([]);
    expect(casesFromRead(undefined, {}, BINDING, binding(0.5))).toEqual([]);
  });

  it("clips long text and long lists", () => {
    const out = clipState({ a: "x".repeat(2_000), b: Array.from({ length: 20 }, (_, i) => i) }) as { a: string; b: number[] };
    expect(out.a.length).toBe(1_501);
    expect(out.b).toHaveLength(12);
  });
});

describe("Jev cases: sampling", () => {
  it("keeps a read near the line and one in ten far from it", () => {
    const db = openDb(":memory:");
    expect(captureCases(db, read({ answers: binding(0.02) }), { random: never })).toBe(0);
    expect(captureCases(db, read({ answers: binding(0.02) }), { random: always })).toBe(1);
    expect(captureCases(db, read(), { random: never })).toBe(1);
  });

  it("skips estimated reads and practice RFPs", () => {
    const db = openDb(":memory:");
    db.insert(practice_rfps).values({ rfp_id: "practice-1", actor_id: "p" }).run();
    expect(captureCases(db, read({ calibrated: false }), { random: always })).toBe(0);
    expect(captureCases(db, read({ rfp_id: "practice-1" }), { random: always })).toBe(0);
  });

  it("takes at most the day's share per line, and the same read once", () => {
    const db = openDb(":memory:");
    const now = new Date("2026-09-27T12:00:00Z");
    const same = read({ state: { draft: "same" } });
    expect(captureCases(db, same, { random: always, now })).toBe(1);
    expect(captureCases(db, same, { random: always, now })).toBe(0);
    for (let i = 1; i < DAILY_PER_LINE + 5; i++) captureCases(db, read(), { random: always, now });
    expect(caseProgress(db).total).toBe(DAILY_PER_LINE);
    expect(captureCases(db, read(), { random: always, now: new Date("2026-09-28T01:00:00Z") })).toBe(1);
  });
});

describe("Jev cases: labelling and the lines", () => {
  function seeded() {
    const db = openDb(":memory:");
    for (const p of [0.9, 0.8, 0.6, 0.4]) captureCases(db, read({ answers: binding(p) }), { random: always });
    captureCases(db, read({ feature: "coverage", questions: [{ kind: "noul", id: "coverage", question: "Does it answer every part?" }], answers: [{ kind: "noul", id: "coverage", probability: 0.5 }] }), { random: always });
    return db;
  }

  it("serves the line with the fewest labels first, and never Jev's probability", () => {
    const db = seeded();
    const first = nextCase(db)!;
    expect(recordCaseLabel(db, { case_id: first.case_id, label: "yes", actor_id: "a" })).toEqual({ ok: true });
    const second = nextCase(db)!;
    expect(second.line).not.toBe(first.line);
    expect(recordCaseLabel(db, { case_id: second.case_id, label: "maybe", actor_id: "a" }).ok).toBe(false);
  });

  it("undoes the last label", () => {
    const db = seeded();
    const c = nextCase(db)!;
    recordCaseLabel(db, { case_id: c.case_id, label: "no", actor_id: "a" });
    expect(lastLabeledCase(db)?.case_id).toBe(c.case_id);
    expect(clearCaseLabel(db, c.case_id)).toEqual({ ok: true });
    expect(caseProgress(db).left).toBe(5);
  });

  it("reads yes as 'should act' on a line that acts above, and no on one that acts below", () => {
    const db = seeded();
    for (const c of db.select().from(jev_cases).all()) recordCaseLabel(db, { case_id: c.case_id, label: c.feature === "coverage" ? "no" : c.probability >= 0.7 ? "yes" : "no", actor_id: "a" });
    const reads = labeledCaseReads(db);
    expect(reads.find((r) => r.line === "drafting.requirement_coverage_min")?.should_act).toBe(true);
    expect(reads.filter((r) => r.line === "drafting.binding_accept" && r.should_act)).toHaveLength(2);
    const rows = caseLines(db, 0.02);
    const b = rows.find((r) => r.key === "drafting.binding_accept")!;
    expect(b.reads).toBe(4);
    expect(b.open).toBe(0);
    expect(b.at_target?.wrong_act).toBe(0);
  });
});
