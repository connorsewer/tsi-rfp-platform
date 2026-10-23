import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { newLedger } from "./extraction-run";
import { draftReplay, loadDraftCase, runDraftEval, scoreDraft } from "./draft-eval";

const c = loadDraftCase();
const DECLINE = c.questions[1];

/** Stands in for the model on a "live" run: writes what the replay store keeps. */
const model: AiGateway["generate"] = async (task, input) => {
  const i = input as { requirement_id: string; retrieved_sources: Array<{ source_object_id: string }> };
  const first = i.retrieved_sources[0].source_object_id;
  const planted = i.requirement_id === c.planted.requirement_id;
  const refs = c.references!;
  const references = i.requirement_id === refs.requirement_id;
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
                : "TSI does this.",
            claims: planted
              ? [{ claim_text: "TSI is HITRUST CSF certified.", source_ids: [c.planted.content_item_id], support_class: "direct_source" }]
              : references
                ? [
                    { claim_text: "Northwind Health System, 6 years.", source_ids: [refs.content_item_id], support_class: "direct_source" },
                    { claim_text: "Lakeside Medical Group, 3 years.", source_ids: [refs.content_item_id], support_class: "direct_source" },
                  ]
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
    expect(missing).toMatchObject({ questions: 14, drafted: 0, not_stored: 14, citation_validity: null });

    const live = newLedger();
    const recorded = scoreDraft(await runDraftEval(c, (db) => draftReplay({ db, ledger: live, dir, live: { generate: model, cap_usd: 5 } })), c.references!.requirement_id);
    expect(live.called).toBe(14);
    // 11 ordinary drafts with three claims each (one valid, one citing a ghost, one uncited), the planted one,
    // the client references (two tables, each citing in its first row, D-279), one decline.
    expect(recorded).toMatchObject({ drafted: 13, declined: 1, not_stored: 0, skipped: 0, claims: 36, cited: 25, blocked_claims: 1, uncaught_blocked_claims: 0 });
    expect(recorded).toMatchObject({ reference_tables: 2, reference_tables_cited: 2, stray_tables: 0 });
    expect(recorded.citation_validity).toBeCloseTo(14 / 25);
    expect(recorded.uncited_share).toBeCloseTo(11 / 36);

    // The planted source reached the question that draws it, so the claim was the model's to repeat.
    const replay = newLedger();
    const again = scoreDraft(await runDraftEval(c, (db) => draftReplay({ db, ledger: replay, dir })), c.references!.requirement_id);
    expect(replay).toMatchObject({ replayed: 14, missing: 0, called: 0 });
    expect(again).toEqual(recorded);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the planted source fictional in its own words", () => {
    expect(c.planted.body).toMatch(/^Fictional text written for the drafting eval/);
    // The references are invented too; the case says so beside them, not in words the model reads.
    expect(c.references!.note).toMatch(/^Invented for the drafting eval/);
    expect(c.references!.body).toMatch(/\.example\b/);
    expect(c.planted.title).toMatch(/fictional/i);
  });
});
