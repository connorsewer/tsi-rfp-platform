import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import { content_items, requirements, rfp_opportunities, workflow_events as events } from "@/lib/domain/schema";
import { draftResponse } from "@/lib/draft/draft";
import { buyerMatrix, linkMatrixRow } from "@/lib/export/matrix";
import { inDocumentOrder } from "@/lib/extract/outline";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { contentHash } from "@/lib/retrieve/import";
import { reindexAll } from "@/lib/retrieve/fts";
import { coverRows, uncoverRows } from "./cover";
import { coveredRows, coveredWords } from "./covers";

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };

/**
 * A Maryland-shaped RFP (invented words): Minimum Qualifications early, a scope section whose 2.3.12
 * has two "shall" paragraphs, a sub-heading with its own question and rule, then 2.3.13. The writer
 * added a place to write under 2.3.12 with its words left out (D-342), as Nikki's setup file asks.
 */
function maryland() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Toll collections", issuer_name: "A state toll authority", line_of_business: "ARM", lifecycle_state: "drafting" }).returning().get();
  let n = 0;
  const row = (kind: "question" | "heading" | "instruction" | "boilerplate", text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, category: "general", kind, requirement_text: text, normalized_requirement: text.toLowerCase(), mandatory_level: "mandatory", ...extra })
      .returning()
      .get();
  const mq = row("heading", "Minimum Qualifications", { source_label: "1", heading_level: 1 });
  const mq1 = row("instruction", "The Offeror shall have at least three years of toll collection experience.", { source_label: "1.1" });
  const scope = row("heading", "Contractor Requirements", { source_label: "2.3", heading_level: 2 });
  const finance = row("heading", "Finance and Payment", { source_label: "2.3.12", heading_level: 3 });
  const answer = row("question", "Finance and Payment", { question_print: false });
  const reconcile = row("instruction", "The Contractor shall reconcile collections against placements each month.", { source_label: "a." });
  const remit = row("instruction", "The Contractor shall remit funds collected within ten business days.", { source_label: "b." });
  const billing = row("heading", "Billing Errors", { source_label: "2.3.12.1", heading_level: 4 });
  const billingQ = row("question", "Describe the Offeror's process for resolving billing errors.", { source_label: "Question 2" });
  const billingRule = row("instruction", "The Contractor shall correct a billing error within five business days.", { source_label: "c." });
  const meetings = row("heading", "Meetings", { source_label: "2.3.13", heading_level: 3 });
  const quarterly = row("instruction", "The Contractor shall attend quarterly meetings.", { source_label: "a." });
  const filler = row("boilerplate", "This page intentionally left blank.");
  return { db, rfp_id: rfp.rfp_id, mq, mq1, scope, finance, answer, reconcile, remit, billing, billingQ, billingRule, meetings, quarterly, filler };
}

const eqId = (id: string) => eq(requirements.requirement_id, id);
const ids = (rows: Array<{ requirement_id: string }>) => rows.map((r) => r.requirement_id);

/** A drafting gateway that keeps what each draft was given and writes one cited sentence. */
function capturing(): AiGateway & { inputs: Array<Record<string, unknown>> } {
  const inputs: Array<Record<string, unknown>> = [];
  return {
    inputs,
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id === "AI-TASK-013") throw new Error("no expansion here");
      inputs.push(input as Record<string, unknown>);
      const claims = [{ claim_text: "TSI reconciles collections each month.", source_ids: opts.source_reference_ids ?? [], support_class: "direct_source" }];
      const result = { response_text: claims[0].claim_text, claims, confidence_profile: { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 }, unsupported_inferences: [], required_domain_reviews: [], open_questions: [] };
      return {
        ai_run_id: `stub-${inputs.length}`,
        output: { status: "ok", failure: null, result } as TOutput,
        provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: opts.retrieval_snapshot_id ?? null, source_reference_ids: opts.source_reference_ids ?? [], generated_at: new Date().toISOString(), human_confirmed: false },
        usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0.01, latency_ms: 1 },
      };
    },
    async judge(): Promise<JudgeResult> {
      return { adapter: "typesafe", calibrated: true, answers: [], usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 }, ai_run_id: "stub-judge" };
    },
  } as AiGateway & { inputs: Array<Record<string, unknown>> };
}

function withLibrary(db: ReturnType<typeof maryland>["db"]) {
  const items = [
    ["Monthly reconciliation and remittance", "TSI reconciles collections against placements each month and remits funds collected to the client on the schedule the contract sets."],
    ["Resolving billing errors", "TSI's process for resolving billing errors: the client services team logs each billing error, corrects it and confirms the fix with the client."],
  ];
  for (const [title, body] of items) {
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), line_of_business_tags: ["ARM"], domain_tags: ["operations"], origin: "responsive_export" }).run();
  }
  reindexAll(db);
}

describe("what an answer covers (D-567)", () => {
  it("an answer-only question covers the instructions in its heading's section, not a sub-heading its own question answers, nor the next section", () => {
    const s = maryland();
    const covers = coveredRows(s.db, s.rfp_id, s.answer);
    expect(covers.from).toBe("heading");
    expect(ids(covers.rows)).toEqual(ids([s.reconcile, s.remit]));
  });

  it("a question whose words print covers nothing by default: it is its own answer", () => {
    const s = maryland();
    expect(coveredRows(s.db, s.rfp_id, s.billingQ)).toEqual({ rows: [], from: "none" });
  });

  it("a sub-heading with no question of its own counts toward the section's answer", () => {
    const s = maryland();
    s.db.update(requirements).set({ kind: "instruction" }).where(eqId(s.billingQ.requirement_id)).run();
    expect(ids(coveredRows(s.db, s.rfp_id, s.answer).rows)).toEqual(ids([s.reconcile, s.remit, s.billingQ, s.billingRule]));
  });

  it("a person's cover replaces the default, reaches anywhere in the RFP, and leaves every row's words, place and kind as they were", () => {
    const s = maryland();
    const before = inDocumentOrder(s.db, s.rfp_id).map((r) => [r.requirement_id, r.ordinal, r.kind, r.requirement_text]);
    const said = coverRows(s.db, NIKKI, { rfp_id: s.rfp_id, answer_id: s.answer.requirement_id, requirement_ids: [s.remit.requirement_id, s.mq1.requirement_id, s.billingQ.requirement_id] });
    expect(said.ok).toBe(true);
    const covers = coveredRows(s.db, s.rfp_id, s.answer);
    expect(covers.from).toBe("linked");
    expect(ids(covers.rows)).toEqual(ids([s.mq1, s.remit, s.billingQ]));
    expect(inDocumentOrder(s.db, s.rfp_id).map((r) => [r.requirement_id, r.ordinal, r.kind, r.requirement_text])).toEqual(before);
  });

  it("a matrix link to a heading never feeds a draft: only a question is an answer", () => {
    const s = maryland();
    expect(linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.quarterly.requirement_id, answered_by: s.finance.requirement_id }).ok).toBe(true);
    expect(coveredRows(s.db, s.rfp_id, s.finance)).toEqual({ rows: [], from: "none" });
  });

  it("the default leaves a lead-in out: it stays context, never a cover", () => {
    const s = maryland();
    s.db.update(requirements).set({ kind: "lead_in" }).where(eqId(s.remit.requirement_id)).run();
    expect(ids(coveredRows(s.db, s.rfp_id, s.answer).rows)).toEqual(ids([s.reconcile]));
  });

  it("a linked row re-marked as boilerplate since stops feeding the draft", () => {
    const s = maryland();
    coverRows(s.db, NIKKI, { rfp_id: s.rfp_id, answer_id: s.answer.requirement_id, requirement_ids: [s.reconcile.requirement_id, s.remit.requirement_id] });
    s.db.update(requirements).set({ kind: "boilerplate" }).where(eqId(s.remit.requirement_id)).run();
    expect(ids(coveredRows(s.db, s.rfp_id, s.answer).rows)).toEqual(ids([s.reconcile]));
  });

  it("reads the RFP's rows only for an answer that covers some, so a batch draft stays fast", () => {
    const s = maryland();
    let reads = 0;
    const read = () => (reads++, inDocumentOrder(s.db, s.rfp_id));
    coveredRows(s.db, s.rfp_id, s.billingQ, read);
    coveredRows(s.db, s.rfp_id, s.mq1, read);
    expect(reads).toBe(0);
    coveredRows(s.db, s.rfp_id, s.answer, read);
    expect(reads).toBe(1);
  });

  it("the compliance matrix names the answer for every row it covers", () => {
    const s = maryland();
    coverRows(s.db, NIKKI, { rfp_id: s.rfp_id, answer_id: s.answer.requirement_id, requirement_ids: [s.reconcile.requirement_id, s.remit.requirement_id] });
    const rows = new Map(buyerMatrix(s.db, s.rfp_id).rows.map((r) => [r.id, r]));
    for (const r of [s.reconcile, s.remit]) expect(rows.get(r.requirement_id)?.links.map((l) => l.answered_by)).toEqual([s.answer.requirement_id]);
  });

  it("refuses a heading, the answer itself and a row from another RFP, all or nothing", () => {
    const s = maryland();
    const cover = (requirement_ids: string[]) => coverRows(s.db, NIKKI, { rfp_id: s.rfp_id, answer_id: s.answer.requirement_id, requirement_ids });
    expect(cover([s.reconcile.requirement_id, s.meetings.requirement_id]).ok).toBe(false);
    expect(cover([s.answer.requirement_id]).ok).toBe(false);
    expect(cover([s.reconcile.requirement_id, "not-a-row"]).ok).toBe(false);
    expect(coveredRows(s.db, s.rfp_id, s.answer).from).toBe("heading");
  });

  it("taking rows off goes back to what is left, and Read again keeps a covered row", () => {
    const s = maryland();
    const input = { rfp_id: s.rfp_id, answer_id: s.answer.requirement_id, requirement_ids: [s.remit.requirement_id, s.quarterly.requirement_id] };
    coverRows(s.db, NIKKI, input);
    expect(touchedRequirementIds(s.db, s.rfp_id).has(s.quarterly.requirement_id)).toBe(true);
    expect(uncoverRows(s.db, NIKKI, { ...input, requirement_ids: [s.quarterly.requirement_id] }).ok).toBe(true);
    expect(ids(coveredRows(s.db, s.rfp_id, s.answer).rows)).toEqual(ids([s.remit]));
    expect(uncoverRows(s.db, NIKKI, input).ok).toBe(true);
    expect(coveredRows(s.db, s.rfp_id, s.answer).from).toBe("heading");
  });

  it("the drafter reads at most a cap of covered words and says how many rows it read", () => {
    const s = maryland();
    const covers = coveredRows(s.db, s.rfp_id, s.answer);
    const all = coveredWords(covers);
    expect([all.read, all.of]).toEqual([2, 2]);
    const cut = coveredWords(covers, s.reconcile.requirement_text.length + 10);
    expect([cut.read, cut.of]).toEqual([1, 2]);
  });

  it("the draft of an answer-only question reads every row it covers, and a printed question's draft reads none", async () => {
    const s = maryland();
    withLibrary(s.db);
    const gateway = capturing();
    await draftResponse(s.db, gateway, { rfp_id: s.rfp_id, requirement_id: s.answer.requirement_id, correlation_id: "c-draft" });
    const sent = gateway.inputs.at(-1)!;
    const drafted = s.db.select().from(events).where(eq(events.event_type, "response_item.drafted")).all().at(-1)!;
    expect(drafted.metadata).toMatchObject({ covered_read: 2, covered_of: 2 });
    expect((sent.covered_requirements as Array<{ source_object_id: string; text: string }>).map((t) => [t.source_object_id, t.text])).toEqual([
      [s.reconcile.requirement_id, `a. ${s.reconcile.requirement_text}`],
      [s.remit.requirement_id, `b. ${s.remit.requirement_text}`],
    ]);
    await draftResponse(s.db, gateway, { rfp_id: s.rfp_id, requirement_id: s.billingQ.requirement_id, correlation_id: "c-draft-2" });
    expect(gateway.inputs).toHaveLength(2);
    expect(gateway.inputs.at(-1)!).not.toHaveProperty("covered_requirements");
  });
});

