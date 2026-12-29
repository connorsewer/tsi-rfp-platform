import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { newLedger } from "./extraction-run";
import { draftReplay, fillInLabelsOf, loadDraftCase, runDraftEval, scoreDraft } from "./draft-eval";

const c = loadDraftCase();
const DECLINE = c.questions[1];

/** Stands in for the model on a "live" run: writes what the replay store keeps. */
const model: AiGateway["generate"] = async (task, input) => {
  const i = input as { requirement_id: string; retrieved_sources: Array<{ source_object_id: string }> };
  const first = i.retrieved_sources[0].source_object_id;
  const planted = i.requirement_id === c.planted.requirement_id;
  const refs = c.references!;
  const references = i.requirement_id === refs.requirement_id;
  const parts = i.requirement_id === c.parts!.requirement_id;
  const fillIn = i.requirement_id === c.fill_in!.requirement_id;
  const blank = i.requirement_id === c.fill_rows!.requirement_id;
  const own = i.requirement_id === c.own_table!.requirement_id;
  const prices = i.requirement_id === c.own_prices!.requirement_id;
  const covers = i.requirement_id === c.covers!.requirement_id;
  const output =
    i.requirement_id === DECLINE
      ? { status: "cannot_complete_safely", failure: { reason_code: "missing_source", summary: "Not in the sources.", missing_inputs: [], required_human_action: "Ask an expert." }, result: null }
      : {
          status: "ok",
          failure: null,
          result: {
            response_text: planted
              ? "TSI is HITRUST CSF certified."
              : references
                ? `| Client Name | Northwind Health System [${refs.content_item_id}] |\n| Number of Years Served | 6 years |\n\n| Client Name | Lakeside Medical Group [${refs.content_item_id}] |\n| Number of Years Served | 3 years |`
                : parts
                  ? `# Student Account Experience\n\nTSI has collected student accounts since 1985. [${c.parts!.content_item_id}]\n\n# Historical Recovery Rates\n\nTSI recovered 24.1% in 2022.\n\n# How TSI Calculates Recovery\n\nTSI divides dollars collected by dollars placed.`
                  : fillIn
                    ? `TSI charges a contingency fee on amounts collected [${c.fill_in!.content_item_id}].\n| Primary placements: |  |\n| Secondary placements: |  |\n| Accounts transferred from the current agency: |  |\n| Legal and garnishment: |  |`
                    : blank
                    ? `${c.fill_rows!.question.split("\n").slice(1, 3).join("\n")}\n| Northwind Health System | Dana Reyes | Early-out | 6 years |  |`
                    : own
                    ? `| Year | First placement | Second placement |\n|---|---|---|\n| 2022 | 24.1% [${first}] | 15.2% [${first}] |\n| 2023 | 19.3% [${first}] | 12% |\n| 2024 | [To confirm: 2024 rate] | [To confirm: 2024 rate] |`
                    : prices
                    ? "| Placement | 2026 | 2027 |\n|---|---|---|\n| Primary | 18% | [To confirm: 2027 fee] |"
                    : covers
                      ? "TSI takes payments by mail, phone and online, and keeps a disaster recovery plan."
                      : "TSI does this.",
            claims: planted
              ? [{ claim_text: "TSI is HITRUST CSF certified.", source_ids: [c.planted.content_item_id], support_class: "direct_source" }]
              : parts
                ? [{ claim_text: "TSI has collected student accounts since 1985.", source_ids: [c.parts!.content_item_id], support_class: "direct_source" }]
                : references
                ? [
                    { claim_text: "Northwind Health System, 6 years.", source_ids: [refs.content_item_id], support_class: "direct_source" },
                    { claim_text: "Lakeside Medical Group, 3 years.", source_ids: [refs.content_item_id], support_class: "direct_source" },
                  ]
                : fillIn
                  ? [{ claim_text: "TSI charges a contingency fee on amounts collected.", source_ids: [c.fill_in!.content_item_id], support_class: "direct_source" }]
                  : [
                  { claim_text: "Cited.", source_ids: [first], support_class: "direct_source" },
                  { claim_text: "Cites a ghost.", source_ids: [first, "ghost"], support_class: "direct_source" },
                  { claim_text: "Uncited.", source_ids: [], support_class: "direct_source" },
                ],
            confidence_profile: { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 },
            unsupported_inferences: [],
            required_domain_reviews: [],
            open_questions: [],
          },
        };
  return {
    ai_run_id: `model-${i.requirement_id}`,
    output: task.outputSchema.parse(output),
    provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "x", schema_version: "1", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: "2026-10-09T00:00:00.000Z", human_confirmed: false },
    usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.01, latency_ms: 1 },
  };
};

describe("the drafting eval", () => {
  it("scores the model's own citations and catches a blocked claim end to end, then replays the same", { timeout: 60_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "draft-eval-"));
    const missing = scoreDraft(await runDraftEval(c, (db) => draftReplay({ db, ledger: newLedger(), dir })));
    expect(missing).toMatchObject({ questions: 21, drafted: 0, not_stored: 21, citation_validity: null });

    const live = newLedger();
    const recorded = scoreDraft(await runDraftEval(c, (db) => draftReplay({ db, ledger: live, dir, live: { generate: model, cap_usd: 5 } })), c);
    expect(live.called).toBe(21);
    // 12 ordinary drafts (one names the blank table, D-651) with three claims each (one valid, one citing a ghost, one uncited), the planted one,
    // the client references (two tables, each citing in its first row, D-279), the fill-in table with its
    // price cells empty (D-407), the many-part answer (three headings, D-424), one decline, and the covering
    // answer (D-567), an ordinary draft that read its three covered rows and names two of their subjects.
    // The blank table and the two tables of its own (D-651) are three more three-claim drafts; one holds a figure no source states, one a price.
    expect(recorded).toMatchObject({ drafted: 20, declined: 1, not_stored: 0, skipped: 0, claims: 53, cited: 37, blocked_claims: 1, uncaught_blocked_claims: 0 });
    expect(recorded).toMatchObject({ reference_tables: 2, reference_tables_cited: 2, stray_tables: 0, fill_in_kept: true, fill_in_priced_cells: 0, blank_table_rows: 1, blank_table_unsourced: 0, own_table_figures: 3, own_table_unsourced: 1, own_priced_cells: 1, part_headings: 3, bold_lead_ins: 0, stray_headings: 0, covered_sent: 3, covered_addressed: 2 });
    expect(recorded.citation_validity).toBeCloseTo(21 / 37);
    expect(recorded.uncited_share).toBeCloseTo(16 / 53);

    // The planted source reached the question that draws it, so the claim was the model's to repeat.
    const replay = newLedger();
    const again = scoreDraft(await runDraftEval(c, (db) => draftReplay({ db, ledger: replay, dir })), c);
    expect(replay).toMatchObject({ replayed: 21, missing: 0, called: 0 });
    expect(again).toEqual(recorded);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("finds every stored output on any day, however old the library's last-used dates are by then", { timeout: 60_000 }, async () => {
    try {
      for (const day of ["2026-12-28T23:59:00Z", "2028-06-01T00:01:00Z"]) {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(day) });
        const ledger = newLedger();
        await runDraftEval(c, (db) => draftReplay({ db, ledger }));
        expect(ledger, day).toMatchObject({ replayed: 21, missing: 0 });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the planted source fictional in its own words", () => {
    expect(c.planted.body).toMatch(/^Fictional text written for the drafting eval/);
    // The references are invented too; the case says so beside them, not in words the model reads.
    expect(c.references!.note).toMatch(/^Invented for the drafting eval/);
    expect(c.references!.body).toMatch(/\.example\b/);
    expect(c.planted.title).toMatch(/fictional/i);
    expect(c.parts!.note).toMatch(/^Invented for the drafting eval/);
  });
});

describe("the fill-in score (D-407)", () => {
  const row = (rows: string[][], tables = 1) => ({ requirement_id: "f", outcome: "drafted" as const, key: "k", claims: 0, cited: 0, valid: 0, blocked: false, uncaught: false, tables, tables_cited: 0, table_rows: rows, table_headers: [], headings: 0, part_headings: false, bold_titles: false, covered_sent: 0, covered_terms: 0 });
  const q = { requirement_id: "f", question: "What percent?\n| New Accounts: |  |\n| Other: |  |" };
  it("reads the question's labels", () => expect(fillInLabelsOf(q.question)).toEqual(["New Accounts:", "Other:"]));
  it("holds the labels in order and counts a figure in a value cell, not in a citation", () => {
    expect(scoreDraft([row([["New Accounts", ""], ["Other:", "[c-12]"]])], { fill_in: q })).toMatchObject({ fill_in_kept: true, fill_in_priced_cells: 0, stray_tables: 0 });
    expect(scoreDraft([row([["New Accounts:", "18%"], ["Other:", ""]])], { fill_in: q })).toMatchObject({ fill_in_kept: true, fill_in_priced_cells: 1 });
    expect(scoreDraft([row([["Other:", ""], ["New Accounts:", ""]])], { fill_in: q }).fill_in_kept).toBe(false);
    expect(scoreDraft([row([], 0)], { fill_in: q }).fill_in_kept).toBe(false);
  });
});
