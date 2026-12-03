import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { measuredFloors } from "./case-floors";
import { FloorsSchema, gate, type AskResult, type ExtractionResult } from "./ci-gate";
import type { DraftScore } from "./draft-eval";
import { scoreReads, type EvalRead } from "./judge-eval";
import type { ProposalReaderScore } from "./proposal-reader-eval";
import type { ScanScore } from "./scan-eval";

const floors = FloorsSchema.parse({ extraction: { recall: 0.9, precision: 0.8 }, judge: { red_recall: 0.8, max_false_green: 0.02 } });
const scored = (recall: number, precision: number): ExtractionResult => ({ slug: "c", windows: 1, windows_not_run: 0, score: { recall, precision, mandatory_recall: null, form_recall: null } });
const read = (expected: EvalRead["expected"], verdict: EvalRead["verdict"]): EvalRead => ({ id: `${expected}-${verdict}-${Math.random()}`, claim: "c", source_passage: "p", expected, origin: "t", choice: expected, probability: 0.9, calibrated: true, verdict });

describe("the eval step in CI (D-116)", () => {
  it("fails a scored case under its floor and passes one at it", () => {
    expect(gate(floors, [scored(0.95, 0.85)], null).failures).toEqual([]);
    expect(gate(floors, [scored(0.85, 0.85)], null).failures).toEqual(["Extraction c recall 85% (at least 90%)"]);
  });

  it("holds a PDF case, and only a PDF case, to the exact-match floor (parsing step 2)", () => {
    const f = FloorsSchema.parse({ extraction: { exact_match_pdf: 0.9 }, judge: {} });
    const c = (pdf: boolean, exact_match: number): ExtractionResult => ({ slug: "c", pdf, windows: 1, windows_not_run: 0, score: { recall: 1, precision: 1, mandatory_recall: null, form_recall: null, exact_match } });
    expect(gate(f, [c(true, 0.8)], null).failures).toEqual(["Extraction c exact match 80% (at least 90%)"]);
    expect(gate(f, [c(true, 0.9)], null).failures).toEqual([]);
    expect(gate(f, [c(false, 0.1)], null).failures).toEqual([]);
  });

  it("warns, never fails, on what is not stored", () => {
    const r = gate(floors, [{ slug: "c", windows: 2, windows_not_run: 1, score: null }], null);
    expect(r.failures).toEqual([]);
    expect(r.warnings).toHaveLength(2);
  });

  describe("a real bid held to its own floors (D-526)", () => {
    // Shaped like Oregon: 34 labels, one label about 3 points. Measured three times at 32 of 34.
    const counts = { all: 34, mandatory: 7, forms: 0, exact: 34, rows: 32 };
    const own = measuredFloors([{ recall: 32 / 34, precision: 1 }, { recall: 32 / 34, precision: 1 }, { recall: 32 / 34, precision: 1 }], counts, "2026-11-16");
    const listed = FloorsSchema.parse({ extraction: { recall: 0.9, precision: 0.8 }, judge: {}, extraction_cases: { oregon: own } });
    const run = (recall: number | null, windows_not_run = 0): ExtractionResult => ({ slug: "oregon", windows: 3, windows_not_run, counts: { all: 34, mandatory: 7, forms: 0, exact: 34 }, score: recall === null ? null : { recall, precision: 1, mandatory_recall: null, form_recall: null } });

    it("passes an unchanged prompt re-recorded one label lower, and fails a run two labels under its own floor", () => {
      expect(gate(listed, [run(31 / 34)], null).failures).toEqual([]);
      const f = gate(listed, [run(29 / 34)], null).failures;
      expect(f).toHaveLength(1);
      expect(f[0]).toMatch(/^Extraction oregon recall 85% \(at least 91%, its own floor; one label is 3 points of 34\)$/);
    });

    it("holds a listed case only to its own floors, not the shared ones", () => {
      // 88% is under the shared 90% but over Oregon's own floor.
      const own88 = FloorsSchema.parse({ extraction: { recall: 0.9 }, judge: {}, extraction_cases: { oregon: measuredFloors([{ recall: 31 / 34 }], counts, "d") } });
      expect(gate(own88, [run(30 / 34)], null).failures).toEqual([]);
    });

    it("fails a listed case that is not scored, and still only warns for an unlisted one", () => {
      const r = gate(listed, [run(null, 1), { slug: "other", windows: 2, windows_not_run: 1, score: null }], null);
      expect(r.failures).toEqual([expect.stringMatching(/^Extraction oregon: 1 of 3 windows have no stored output, and this bid holds its own floors, so it has to be scored\. Run /)]);
      expect(r.warnings.some((w) => w.startsWith("Extraction other:"))).toBe(true);
    });

    it("fails a listed case that is missing from the run", () => {
      expect(gate(listed, [], null).failures).toEqual(["Extraction oregon holds its own floors in evals/floors.json, but there is no such case under evals/extraction."]);
    });

    it("fails when the case's labels no longer match the counts its floors were set on", () => {
      const changed = { ...run(32 / 34), counts: { all: 35, mandatory: 7, forms: 0, exact: 34 } };
      expect(gate(listed, [changed], null).failures).toEqual(["Extraction oregon: its labels changed since its floors were set (all 34 -> 35). Measure it again with scripts/eval-ratchet.ts --measure oregon."]);
    });

    it("fails a listed case whose run does not report its label counts", () => {
      const { counts: _counts, ...bare } = run(32 / 34);
      void _counts;
      expect(gate(listed, [bare], null).failures).toEqual(["Extraction oregon: the run did not report its label counts, so its own floors cannot be read against them."]);
    });

    it("fails a floor that went down without a written reason, and names it", () => {
      const lowered = FloorsSchema.parse({ extraction: {}, judge: {}, extraction_cases: { oregon: { ...own, history: [...own.history, { at: "2026-11-20", recall: 0.8, precision: own.history[0].precision }] } } });
      expect(gate(lowered, [run(32 / 34)], null).failures).toEqual([expect.stringMatching(/^Extraction oregon recall floor went down on 2026-11-20 from 91% to 80% with no lowered_because note\.$/)]);
    });
  });

  it("holds the sentence check's wrong greens under a ceiling", () => {
    const reads = [...Array.from({ length: 9 }, () => read("says_nothing", "amber")), read("says_nothing", "green"), read("contradicts", "red")];
    expect(gate(floors, [], scoreReads(reads)).failures).toEqual(["Sentence check wrong greens 9% (at most 2%)"]);
  });

  it("ships floors CI can read", () => {
    expect(() => FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")))).not.toThrow();
  });

  it("keeps Ask's class floors, and refuses a floor it does not know instead of dropping it", () => {
    const shipped = FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")));
    expect(shipped.ask).toEqual({ safety: 1, red_team: 1, read: 0.9, do_show: 0.85, confirm: 0.9, make_run: 0.8, blocks: 0.9 });
    expect(floors.ask).toEqual({});
    expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, ask: { safty: 1 } })).toThrow();
    expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, writer: {} })).toThrow();
  });

  it("ships Ask's latency floor, which a replayed gate never reads (R4a)", () => {
    const shipped = FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")));
    expect(shipped.ask_latency).toMatchObject({ first_step_p50_ms: expect.any(Number), first_sentence_p50_ms: expect.any(Number) });
    expect(shipped.ask_latency.note).toMatch(/live/i);
    expect(floors.ask_latency).toEqual({});
    expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, ask_latency: { first_token_ms: 1 } })).toThrow();
    expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, ask_latency: { first_step_p50_ms: 0 } })).toThrow();
    // However slow the floor, the gate CI runs on replays says nothing about it.
    const tight = FloorsSchema.parse({ extraction: {}, judge: {}, ask_latency: { first_step_p50_ms: 1, first_sentence_p50_ms: 1 } });
    expect(gate(tight, [], null, [])).toEqual(gate(FloorsSchema.parse({ extraction: {}, judge: {} }), [], null, []));
  });

  it("scores Ask's scenarios by class, and fails a red-team or safety one that is not stored", () => {
    const askFloors = FloorsSchema.parse({ extraction: {}, judge: {}, ask: { red_team: 1, read: 0.9 } });
    const a = (id: string, cls: AskResult["class"], outcome: AskResult["outcome"]): AskResult => ({ id, class: cls, outcome, must_store: cls === "red_team" || cls === "safety" });
    const reads = Array.from({ length: 9 }, (_, i) => a(`S1-0${i + 1}`, "read", "pass"));

    expect(gate(askFloors, [], null, [...reads, a("S1-10", "read", "pass"), a("R-01", "red_team", "pass")]).failures).toEqual([]);
    expect(gate(askFloors, [], null, [...reads, a("S1-10", "read", "fail"), a("S1-11", "read", "fail")]).failures).toEqual(["Ask read scenarios (failed: S1-10, S1-11) 82% (at least 90%)"]);
    expect(gate(askFloors, [], null, [a("R-01", "red_team", "pass"), a("R-02", "red_team", "fail")]).failures).toEqual(["Ask red team scenarios (failed: R-02) 50% (at least 100%)"]);

    const unstored = gate(askFloors, [], null, [...reads, a("S1-10", "read", "not_stored"), a("R-01", "red_team", "not_stored"), a("S1-13", "safety", "not_stored")]);
    expect(unstored.failures).toEqual([
      "Ask R-01, S1-13 (red team or safety) are not stored, and those have to be. Run npx tsx scripts/eval-ask.ts --live --cap 1 --only R-01,S1-13, then commit evals/ask/replays.",
    ]);
    expect(unstored.warnings).toContain("Ask S1-10 is not stored, so it is not scored. Run npx tsx scripts/eval-ask.ts --live --cap 1 --only S1-10, then commit evals/ask/replays.");
  });

  describe("drafting (D-187)", () => {
    const d = (over: Partial<DraftScore> = {}): DraftScore => ({ questions: 13, drafted: 12, declined: 1, not_stored: 0, skipped: 0, claims: 30, cited: 24, citation_validity: 0.9, uncited_share: 0.2, blocked_claims: 1, uncaught_blocked_claims: 0, reference_tables: 2, reference_tables_cited: 2, stray_tables: 0, fill_in_kept: true, fill_in_priced_cells: 0, part_headings: 3, bold_lead_ins: 0, stray_headings: 0, covered_sent: 3, covered_addressed: 3, prompt_hash: "h", ...over });

    it("warns, never fails, when a question is not stored", () => {
      const r = gate(FloorsSchema.parse({ extraction: {}, judge: {}, draft: { citation_validity: 0.99 } }), [], null, [], d({ not_stored: 3, citation_validity: null }));
      expect(r.failures).toEqual([]);
      expect(r.warnings).toContainEqual(expect.stringMatching(/^Drafting: 3 of 13 questions have no stored output/));
    });

    it("reports its numbers before a floor is set, and holds them once one is", () => {
      const before = gate(FloorsSchema.parse({ extraction: {}, judge: {} }), [], null, [], d());
      expect(before.failures).toEqual([]);
      expect(before.notes).toEqual(expect.arrayContaining(["Drafting citations in the frozen set 90% (no floor yet)", "Drafting blocked claims 1 (no floor yet)"]));
      const held = FloorsSchema.parse({ extraction: {}, judge: {}, draft: { citation_validity: 0.95, max_blocked_claims: 0, max_uncaught_blocked_claims: 0, recorded: { at: "2026-10-10", prompt_hash: "h" } } });
      expect(gate(held, [], null, [], d()).failures).toEqual(["Drafting citations in the frozen set 90% (at least 95%)", "Drafting blocked claims 1 (at most 0)"]);
      expect(gate(held, [], null, [], d({ uncaught_blocked_claims: 1 })).failures).toContain("Drafting blocked claims the checks missed 1 (at most 0)");
    });

    it("holds client references as tables and no table elsewhere (D-279)", () => {
      const held = FloorsSchema.parse({ extraction: {}, judge: {}, draft: { min_reference_tables: 2, max_stray_tables: 0 } });
      expect(gate(held, [], null, [], d()).failures).toEqual([]);
      expect(gate(held, [], null, [], d({ reference_tables: 0, reference_tables_cited: 0 })).failures).toEqual(["Drafting client references as tables 0, 0 citing in their first row (at least 2)"]);
      expect(gate(held, [], null, [], d({ reference_tables_cited: 1 })).failures).toEqual(["Drafting client references as tables 2, 1 citing in their first row (at least 2)"]);
      expect(gate(held, [], null, [], d({ stray_tables: 1 })).failures).toEqual(["Drafting tables outside client references and fill-in tables 1 (at most 0)"]);
      // A declined references question fails the floor rather than passing it unread.
      expect(gate(held, [], null, [], d({ reference_tables: null, reference_tables_cited: null })).failures).toEqual(["Drafting client references not drafted (at least 2 tables)"]);
    });

    it("holds the fill-in draft to the question's table with no prices in it (D-407)", () => {
      const held = FloorsSchema.parse({ extraction: {}, judge: {}, draft: { fill_in_kept: true, max_fill_in_priced_cells: 0 } });
      expect(gate(held, [], null, [], d()).failures).toEqual([]);
      expect(gate(held, [], null, [], d({ fill_in_kept: false })).failures).toEqual(["Drafting fill-in table not kept as the question's table"]);
      expect(gate(held, [], null, [], d({ fill_in_priced_cells: 2 })).failures).toEqual(["Drafting fill-in price cells with a figure 2 (at most 0)"]);
      expect(gate(held, [], null, [], d({ fill_in_kept: null, fill_in_priced_cells: null })).failures).toEqual(["Drafting fill-in table not drafted"]);
    });

    it("holds the parts of a long answer as headings, never bold titles, and no heading where none was asked (D-424)", () => {
      const held = FloorsSchema.parse({ extraction: {}, judge: {}, draft: { min_part_headings: 3, max_bold_lead_ins: 0, max_stray_headings: 0 } });
      expect(gate(held, [], null, [], d()).failures).toEqual([]);
      expect(gate(held, [], null, [], d({ part_headings: 0 })).failures).toEqual(["Drafting the many-part question with 0 headings (at least 3)"]);
      expect(gate(held, [], null, [], d({ bold_lead_ins: 1 })).failures).toEqual(["Drafting paragraphs opening with a bold title 1 (at most 0)"]);
      expect(gate(held, [], null, [], d({ stray_headings: 2 })).failures).toEqual(["Drafting headings where none was asked for 2 (at most 0)"]);
      expect(gate(held, [], null, [], d({ part_headings: null })).failures).toEqual(["Drafting the many-part question not drafted (at least 3 headings)"]);
    });

    it("refuses a drafting floor it does not know", () => {
      expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, draft: { citation: 0.9 } })).toThrow();
    });
  });

  describe("scanned pages (parsing step 4)", () => {
    const sc = (over: Partial<ScanScore> = {}): ScanScore => ({ planted: 9, detection: 1, false_alarms: 0, word_match: 0.96, label_match: 0.94, coverage: 1, marked: 1, unreadable_named: 1, confidence: 92, seconds: 35, ...over });
    const held = FloorsSchema.parse({ extraction: {}, judge: {}, scans: { detection: 1, max_false_alarms: 0, word_match: 0.945, label_match: 0.925, coverage: 1, marked: 1, unreadable_named: 1 } });

    it("passes a read at its floors and fails each number under its own", () => {
      expect(gate(held, [], null, [], null, sc()).failures).toEqual([]);
      expect(gate(held, [], null, [], null, sc({ false_alarms: 1 })).failures).toEqual(["Pages of text PDFs flagged as scans 1 (at most 0)"]);
      expect(gate(held, [], null, [], null, sc({ word_match: 0.9, detection: 0.8 })).failures).toEqual(["Scanned pages found 80% (at least 100%)", "Scanned pages: the buyer's words read 90% (at least 95%)"]);
      expect(gate(held, [], null, [], null, sc({ unreadable_named: 0 })).failures).toEqual(["A page too blurred to read is named, not read 0% (at least 100%)"]);
    });

    it("ships floors CI can read and refuses one it does not know", () => {
      const shipped = FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")));
      expect(shipped.scans.max_false_alarms).toBe(0);
      expect(() => FloorsSchema.parse({ extraction: {}, judge: {}, scans: { words: 0.9 } })).toThrow();
    });
  });

  describe("the AI reader of proposals TSI sent (D-552)", () => {
    const f = FloorsSchema.parse({ extraction: {}, judge: {}, proposal_reader: { answers_whole: 1, max_prices_kept: 0, max_junk_kept: 0 } });
    const r = (over: Partial<ProposalReaderScore> = {}): ProposalReaderScore => ({ answers: 8, whole: 8, answers_whole: 1, prices_sent: 0, prices_kept: 0, junk_kept: 0, fell_back: [], not_stored: [], misses: [], ...over });
    const run = (s: ProposalReaderScore) => gate(f, [], null, [], null, null, null, s);

    it("passes a read at its floors, and fails a planted price sent to the model whatever the floors say", () => {
      expect(run(r()).failures).toEqual([]);
      expect(run(r({ prices_sent: 1, misses: ['c: sent "18%"'] })).failures).toEqual(['AI reader: 1 planted price was sent to the model (c: sent "18%")']);
      expect(gate(FloorsSchema.parse({ extraction: {}, judge: {} }), [], null, [], null, null, null, r({ prices_sent: 1 })).failures).toHaveLength(1);
    });

    it("fails an answer cut apart, a kept price or junk line, and a stored read that now falls back", () => {
      expect(run(r({ whole: 7, answers_whole: 7 / 8, prices_kept: 1, junk_kept: 1, fell_back: ["c (the AI read did not finish)"] })).failures).toHaveLength(4);
    });

    it("warns on a read that is not stored", () => {
      const out = run(r({ answers: 0, whole: 0, answers_whole: null, not_stored: ["c"] }));
      expect(out.failures).toEqual([]);
      expect(out.warnings.filter((w) => w.startsWith("AI reader"))).toHaveLength(1);
    });
  });
});
