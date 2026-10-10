import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { coverage, parseCaseLabels, scoreExtraction, totalScore, type ExtractedItem, type ExtractionLabel } from "./extraction-eval";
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

  const output = {
    status: "ok",
    failure: null,
    result: {
      requirements: ["The proponent must hold a licence.", "Describe your complaint handling process."].map((t, i) => ({
        temp_id: `R-${i}`,
        parent_temp_id: null,
        requirement_text: t,
        normalized_requirement: t.toLowerCase(),
        category: "licensing",
        kind: "question",
        heading_level: null,
        mandatory_level: "mandatory",
        response_type: "narrative",
        character_limit: null,
        page_limit: null,
        evaluation_weight: null,
        source_label: `4.${i + 1}`,
        citations: [],
      })),
      required_artifacts: [],
    },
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
    const fake: AiGateway["generate"] = async () => {
      calls++;
      return { ai_run_id: "live", output: output as never, provenance: {} as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } } as never;
    };
    const capped = newLedger();
    await runCase(c, (db) => replayGateway({ dir, ledger: capped, db, live: { generate: fake, cap_usd: 1e-9 } }), capped);
    expect(calls).toBe(0);
    expect(capped.over_cap).toBe(1);

    const live = newLedger();
    const paid = await runCase(c, (db) => replayGateway({ dir, ledger: live, db, live: { generate: fake, cap_usd: 1 } }), live);
    expect(calls).toBe(1);
    expect(live.spent_usd).toBeCloseTo(0.001);
    expect(paid.items).toHaveLength(2);
    expect(fs.readdirSync(path.join(dir, "replays"))).toHaveLength(1);

    const again = newLedger();
    const replayed = await runCase(c, (db) => replayGateway({ dir, ledger: again, db }), again);
    expect(again.replayed).toBe(1);
    expect(again.missing).toBe(0);
    expect(scoreExtraction(c.labels.requirements, replayed.items).recall).toBe(1);
  });
});
