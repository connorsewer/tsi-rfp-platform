import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { coverage, exactMatch, parseCaseLabels, scoreExtraction, totalScore, type ExtractedItem, type ExtractionLabel } from "./extraction-eval";
import { classified, passageClass } from "@/lib/extract/stub-gateway";
import { findCases, loadCase, newLedger, replayGateway, runCase, stableId } from "./extraction-run";

const labels: ExtractionLabel[] = [
  { id: "4.1", text: "hold a valid collection agency licence in British Columbia", mandatory: true },
  { id: "4.3", text: "store all City data in Canada", mandatory: true },
  { id: "form-b", text: "signed Form of Proposal (Appendix B)", form: true, mandatory: true },
  { id: "q1", text: "Describe your complaint handling process" },
  { id: "late", text: "Late proposals will not be accepted", optional: true },
];
const row = (ref: string, text: string, extra: Partial<ExtractedItem> = {}): ExtractedItem => ({ ref, text, kind: "requirement", ...extra });

describe("extraction eval scoring (AI plan 2.1)", () => {
  it("reads a label's words in a row, plurals as singulars", () => {
    expect(coverage("three client references", "Provide 3 client reference letters, three in all")).toBe(1);
    expect(coverage("store all City data in Canada", "All City data must stay in Canada")).toBeCloseTo(0.8);
    expect(coverage("store all City data in Canada", "Describe your data retention")).toBeCloseTo(0.2);
  });

  it("scores recall, mandatory and form recall, precision, misses and extras", () => {
    const items = [
      row("a", "The proponent must hold a valid collection agency licence in British Columbia."),
      row("b", "Describe your complaint handling process."),
      row("c", "Describe your complaint handling process, including escalation."), // a repeat
      row("d", "Request for Proposals RFP-2026-117"), // noise
      row("e", "Late proposals will not be accepted."), // optional: matched, not counted
      row("f", "Context the model marked as such", { kind: "boilerplate" }),
      { ref: "artifact:Form", text: "Signed Form of Proposal (Appendix B)", kind: "artifact", artifact: true },
    ];
    const s = scoreExtraction(labels, items);
    expect(s.labeled).toBe(4);
    expect(s.found).toBe(3);
    expect(s.missed.map((m) => m.id)).toEqual(["4.3"]);
    expect(s.mandatory).toEqual({ labeled: 3, found: 2 });
    expect(s.forms).toEqual({ labeled: 1, found: 1 });
    expect(s.matches["form-b"]).toBe("artifact:Form");
    // Boilerplate and artifacts are left out of precision; the repeat counts as matched.
    expect(s.rows).toBe(5);
    expect(s.repeats).toBe(1);
    expect(s.extra.map((e) => e.ref)).toEqual(["d"]);
    expect(s.precision).toBeCloseTo(4 / 5);
  });

  it("takes a row carrying the label's own id with fewer of its words", () => {
    const s = scoreExtraction([{ id: "M-3", text: "current SOC 2 Type II report issued within the last twelve months" }], [row("x", "SOC 2 Type II report", { source_label: "M-3." })]);
    expect(s.found).toBe(1);
  });

  it("counts the parts of a split question as matched, and one row finds one label", () => {
    const s = scoreExtraction(
      [
        { id: "q", text: "Describe your data security program, including encryption, access controls and incident response" },
        { id: "q2", text: "Describe your data security program" },
      ],
      [row("p", "Describe your data security program, including encryption, access controls and incident response."), row("c", "Encryption at rest and in transit", { parent_ref: "p" })],
    );
    expect(s.found).toBe(1);
    expect(s.parts).toBe(1);
    expect(s.extra).toHaveLength(0);
  });

  it("finds a label in adjacent rows under one heading that carry it only together, never in rows apart", () => {
    // Maple Ridge 117 and 118: the source puts the deadline and the method on two lines, and so does the extractor.
    const label = { id: "2-submit", text: "Proposal submission deadline October 30, 2026 electronic upload to the bids portal BC Bid", mandatory: true };
    const deadline = row("d", "Proposal submission deadline: October 30, 2026, 2:00 PM Pacific Time", { parent_ref: "h", kind: "instruction" });
    const method = row("m", "Submission method: electronic upload to the City's bids portal (BC Bid).", { parent_ref: "h", kind: "instruction" });
    const late = row("l", "Late proposals will not be accepted.", { parent_ref: "h", kind: "instruction" });
    const s = scoreExtraction([label], [deadline, method, late]);
    expect(s).toMatchObject({ found: 1, mandatory_recall: 1, joined: 2, matches: { "2-submit": "d" } });
    expect(s.extra.map((e) => e.ref)).toEqual(["l"]);

    // Not adjacent, or under different headings: still a miss and two extras.
    expect(scoreExtraction([label], [deadline, late, method]).found).toBe(0);
    expect(scoreExtraction([label], [deadline, { ...method, parent_ref: "other" }]).found).toBe(0);
    // A heading carrying part of the label never opens or joins a run.
    expect(scoreExtraction([label], [row("k", "Proposal submission deadline: October 30, 2026", { parent_ref: "h", kind: "heading" }), method]).found).toBe(0);
  });

  it("lets a counted label pick a row before an optional one that matches it better", () => {
    const s = scoreExtraction(
      [
        { id: "submit", text: "Proposals must be submitted electronically through SaskTenders by October 21", mandatory: true },
        { id: "late", text: "Late proposals will not be accepted", optional: true },
      ],
      [row("m", "Proposals must be submitted electronically through SaskTenders. Late proposals will not be accepted.")],
    );
    expect(s.matches).toEqual({ submit: "m" });
    expect(s.found).toBe(1);
  });

  it("adds cases up by label and row", () => {
    const a = scoreExtraction(labels, [row("a", "hold a valid collection agency licence in British Columbia")]);
    const b = scoreExtraction(labels, [row("b", "store all City data in Canada"), row("n", "noise row about nothing")]);
    const t = totalScore([a, b]);
    expect(t.found).toBe(2);
    expect(t.labeled).toBe(8);
    expect(t.mandatory_recall).toBeCloseTo(2 / 6);
    expect(t.precision).toBeCloseTo(2 / 3);
  });
});

describe("exact match (parsing step 2)", () => {
  const fau: ExtractionLabel = { id: "1", label: "1", kind: "instruction", text: "EXECUTION OF PROPOSAL: All responses must be submitted using the Florida Atlantic University electronic sourcing system" };
  const words = "EXECUTION OF PROPOSAL: All responses must be submitted using the Florida Atlantic University (“FAU” or “University”) electronic sourcing system. All costs…";

  it("takes the RFP's words in order, with the buyer's number and the kind", () => {
    expect(exactMatch(fau, row("a", words, { source_label: "1.", kind: "instruction" }))).toBe(true);
    // The model's rewording, the wrong number, the wrong kind, or words out of order: not exact.
    expect(exactMatch(fau, row("b", "Submit all responses through FAU's electronic sourcing system.", { source_label: "1", kind: "instruction" }))).toBe(false);
    expect(exactMatch(fau, row("c", words, { source_label: "2", kind: "instruction" }))).toBe(false);
    expect(exactMatch(fau, row("d", words, { source_label: "1", kind: "question" }))).toBe(false);
    expect(exactMatch(fau, row("e", `Note: ${words}`, { source_label: "1", kind: "instruction" }))).toBe(false);
  });

  it("checks the number and the kind only where the label gives them, and a null number means none", () => {
    const bullet: ExtractionLabel = { id: "sow", label: null, text: "Review submitted charges for completeness and accuracy" };
    expect(exactMatch(bullet, row("a", "Review submitted charges for completeness and accuracy.", { source_label: null, kind: "instruction" }))).toBe(true);
    expect(exactMatch(bullet, row("b", "Review submitted charges for completeness and accuracy.", { source_label: "a" }))).toBe(false);
    const s = scoreExtraction([fau, bullet], [row("x", words, { source_label: "1", kind: "instruction" })]);
    expect(s.exact).toMatchObject({ labeled: 2, found: 1 });
    expect(s.exact_match).toBe(0.5);
  });
});

describe("case labels (AI plan 2.1)", () => {
  it("reads a labels file and names what is wrong with a bad one", () => {
    const c = parseCaseLabels(JSON.stringify({ name: "Test", requirements: [{ id: "1", text: "Describe it", mandatory: true }] }));
    expect(c.requirements[0].mandatory).toBe(true);
    expect(() => parseCaseLabels("{")).toThrow(/not JSON/);
    expect(() => parseCaseLabels(JSON.stringify({ name: "T", requirements: [] }))).toThrow(/requirements/);
    expect(() => parseCaseLabels(JSON.stringify({ name: "T", requirements: [{ id: "1", text: "abc" }, { id: "1", text: "def" }] }))).toThrow(/used twice/);
    expect(() => parseCaseLabels(JSON.stringify({ name: "T", requirements: [{ id: "1", text: "abc", mandatory: "yes" }] }))).toThrow(/mandatory/);
  });

  it("every committed case loads", () => {
    const dirs = findCases(path.join(process.cwd(), "evals/extraction"));
    expect(dirs.length).toBeGreaterThanOrEqual(3);
    for (const d of dirs) expect(loadCase(d).labels.requirements.length).toBeGreaterThan(0);
  });
});

describe("extraction replay (AI plan 2.1)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "eval-extraction-"));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "tiny");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "rfp.txt"), "CITY OF TEST\n\n4.1 The proponent must hold a licence.\n\n4.2 Describe your complaint handling process.\n");
  fs.writeFileSync(path.join(dir, "labels.json"), JSON.stringify({ name: "Tiny", requirements: [{ id: "4.1", text: "hold a licence", mandatory: true }, { id: "4.2", text: "Describe your complaint handling process" }] }));

  // The tiny RFP's passages: the city's name, then 4.1 and 4.2.
  const outputs: Record<string, unknown> = {
    "AI-TASK-036": classified([passageClass("P1", { kind: "boilerplate" }), passageClass("P2", { category: "licensing" }), passageClass("P3")]),
    "AI-TASK-037": { status: "ok", failure: null, result: { passages: [{ id: "P1", kind: "boilerplate" }, { id: "P2", kind: "question" }, { id: "P3", kind: "question" }] } },
  };

  it("ids repeat, so prompts repeat", () => {
    expect(stableId("a")).toBe(stableId("a"));
    expect(stableId("a")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("costs nothing without a stored output, pays within the cap, then replays", async () => {
    const c = loadCase(dir);
    const ledger = newLedger();
    const cached = await runCase(c, (db) => replayGateway({ dir, ledger, db }), ledger);
    expect(cached.windows_not_run).toBe(1);
    expect(cached.items).toHaveLength(0);
    expect(ledger.missing).toBe(1);
    expect(ledger.estimate_usd).toBeGreaterThan(0);

    // A cap below the estimate stops the call before it is made.
    let calls = 0;
    const fake: AiGateway["generate"] = async (task) => {
      calls++;
      return { ai_run_id: "live", output: outputs[task.id] as never, provenance: {} as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } } as never;
    };
    const capped = newLedger();
    await runCase(c, (db) => replayGateway({ dir, ledger: capped, db, live: { generate: fake, cap_usd: 1e-9 } }), capped);
    expect(calls).toBe(0);
    expect(capped.over_cap).toBe(1);

    const live = newLedger();
    const paid = await runCase(c, (db) => replayGateway({ dir, ledger: live, db, live: { generate: fake, cap_usd: 1 } }), live);
    // Both reads: what each passage is, and the second read of which ones are questions.
    expect(calls).toBe(2);
    expect(live.spent_usd).toBeCloseTo(0.002);
    expect(paid.items.map((i) => [i.source_label, i.text])).toEqual([
      [null, "CITY OF TEST"],
      ["4.1", "The proponent must hold a licence."],
      ["4.2", "Describe your complaint handling process."],
    ]);
    expect(fs.readdirSync(path.join(dir, "replays"))).toHaveLength(2);

    const again = newLedger();
    const replayed = await runCase(c, (db) => replayGateway({ dir, ledger: again, db }), again);
    expect(again.replayed).toBe(2);
    expect(again.missing).toBe(0);
    expect(scoreExtraction(c.labels.requirements, replayed.items).recall).toBe(1);
  });
});
