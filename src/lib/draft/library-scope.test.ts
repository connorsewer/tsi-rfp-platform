import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, library_company_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { contentHash } from "@/lib/retrieve/import";
import { reindexAll } from "@/lib/retrieve/fts";
import { searchContent } from "@/lib/retrieve/search";
import { readCompanyScope, namesTsi } from "@/lib/library/company-scope";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { biddingEntity } from "@/lib/rfp/entity";
import { draftResponse } from "./draft";
import { libraryScope, libraryScopeLine } from "./library-scope";

const ARM_WORDS = "accounts receivable management, third-party and first-party collections";

/** D-202: a DebtNext or VetVantage bid drafts from shared entries only once each is read as company-neutral. */

const ENTRIES = {
  tsiSoc: { title: "Do you have a SOC 2 Type II report?", body: "TSI completes an annual SOC 2 Type II audit of its collection platform.", tags: ["OTHER"] },
  collections: { title: "How do your collectors handle disputes?", body: "Our collectors log every dispute and pause collection activity until it is resolved.", tags: ["OTHER"] },
  ethics: { title: "Do you have a code of conduct?", body: "A written code of conduct covers every employee, reviewed each year by the board.", tags: ["OTHER"] },
  debtnext: { title: "Describe your receivables platform security", body: "DebtNext encrypts every receivable record at rest and in transit.", tags: ["DEBTNEXT"] },
  arm: { title: "Describe your collection security controls", body: "Encryption at rest covers every collection account record.", tags: ["ARM"] },
};
type Key = keyof typeof ENTRIES;

function seed(rfp: { entity: "TSI" | "DEBTNEXT" | "VETVANTAGE" | null; line_of_business: "ARM" | "DEBTNEXT" | "OTHER" }) {
  const db = openDb(":memory:");
  const ids = {} as Record<Key, string>;
  for (const [k, e] of Object.entries(ENTRIES) as Array<[Key, (typeof ENTRIES)[Key]]>) {
    ids[k] = db
      .insert(content_items)
      .values({ title: e.title, content_type: "atomic_answer", content_text_or_reference: e.body, content_hash: contentHash(e.title, e.body), line_of_business_tags: e.tags, domain_tags: [], origin: "responsive_export", usage_count: 3 })
      .returning()
      .get().content_item_id;
  }
  reindexAll(db);
  const row = db.insert(rfp_opportunities).values({ rfp_name: "WR Berkley receivables", issuer_name: "WR Berkley", lifecycle_state: "drafting", ...rfp }).returning().get();
  return { db, ids, rfp: row };
}

const found = (db: Db, rfp: { entity: string | null; line_of_business: string }, query: string) => {
  const s = libraryScope(rfp);
  return searchContent(db, { query, lob: s.lob, excludeLob: s.excludeLob, sharedIfNeutral: s.sharedIfNeutral, usableOnly: true }).map((h) => h.content_item_id);
};

function stubJudge(neutral: Record<string, number>) {
  const asked: string[] = [];
  const judge = async (state: Record<string, unknown>, questions: JudgeQuestion[]): Promise<JudgeResult> => {
    asked.push(String(state.title));
    const p = neutral[String(state.title)];
    return { adapter: "typesafe", calibrated: true, answers: p === undefined ? [] : questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: p })), usage: { input_tokens: 10, output_tokens: 0, cost_usd: 0, latency_ms: 1 }, ai_run_id: `jev-${asked.length}` };
  };
  return { judge, asked };
}

describe("the bidding company", () => {
  it("reads DebtNext or VetVantage from the line when the entity was left on TSI", () => {
    expect(biddingEntity("TSI", "DEBTNEXT")).toBe("DEBTNEXT");
    expect(biddingEntity(null, "VETVANTAGE")).toBe("VETVANTAGE");
    expect(biddingEntity("DEBTNEXT", "ARM")).toBe("DEBTNEXT");
    // UAS and TSI Canada stay what the entity says: only the branded companies follow the line.
    expect(biddingEntity("TSI", "LOAN_SERVICING")).toBe("TSI");
    expect(biddingEntity("TSI_CANADA", "ARM")).toBe("TSI_CANADA");
    expect(biddingEntity(null, "ARM")).toBe("TSI");
  });

  it("narrows only a branded bid's shared entries", () => {
    expect(libraryScope({ entity: "DEBTNEXT", line_of_business: "DEBTNEXT" })).toEqual({ bidder: "DEBTNEXT", lob: ["DEBTNEXT", "OTHER"], excludeLob: ["TSI_CANADA", "VETVANTAGE"], sharedIfNeutral: true });
    expect(libraryScope({ entity: "TSI", line_of_business: "ARM" })).toEqual({ bidder: "TSI", lob: ["ARM", "OTHER"], excludeLob: ["TSI_CANADA", "DEBTNEXT", "VETVANTAGE"], sharedIfNeutral: false });
  });
});

describe("shared entries in a DebtNext bid", () => {
  it("leaves out every unread shared entry, keeps DebtNext's own, and leaves a TSI bid as it was", async () => {
    const { db, ids, rfp } = seed({ entity: "DEBTNEXT", line_of_business: "DEBTNEXT" });
    expect(found(db, rfp, "SOC 2 audit report")).toEqual([]);
    expect(found(db, rfp, "encrypts receivable record")).toEqual([ids.debtnext]);
    expect(found(db, { entity: "TSI", line_of_business: "ARM" }, "SOC 2 audit report")).toEqual([ids.tsiSoc]);
    // An RFP whose entity was left on TSI with the DebtNext line is scoped the same way.
    expect(found(db, { entity: "TSI", line_of_business: "DEBTNEXT" }, "SOC 2 audit report")).toEqual([]);
  });

  it("takes in a shared entry Jev reads as neutral, at its current words only", async () => {
    const { db, ids, rfp } = seed({ entity: "DEBTNEXT", line_of_business: "DEBTNEXT" });
    const { judge, asked } = stubJudge({ [ENTRIES.collections.title]: 0.2, [ENTRIES.ethics.title]: 0.93 });
    const r = await readCompanyScope(db, judge);
    // The SOC answer names TSI: settled with no Jev read.
    expect(asked.sort()).toEqual([ENTRIES.collections.title, ENTRIES.ethics.title].sort());
    expect(r).toMatchObject({ shared: 3, names_tsi: 1, jev_reads: 2, neutral: 1, failed: 0 });
    expect(found(db, rfp, "code of conduct employee")).toEqual([ids.ethics]);
    expect(found(db, rfp, "collectors dispute")).toEqual([]);
    expect(found(db, rfp, "SOC 2 audit report")).toEqual([]);

    // Changed words have no current read: out again until the next pass, which reads only that entry.
    const body = "A written code of conduct covers every TSI employee.";
    db.update(content_items).set({ content_text_or_reference: body, content_hash: contentHash(ENTRIES.ethics.title, body) }).where(eq(content_items.content_item_id, ids.ethics)).run();
    reindexAll(db);
    expect(found(db, rfp, "code of conduct employee")).toEqual([]);
    asked.length = 0;
    const again = await readCompanyScope(db, judge);
    expect(again).toMatchObject({ current: 2, names_tsi: 1, jev_reads: 0 });
    expect(found(db, rfp, "code of conduct employee")).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("estimates without saving or asking anything", async () => {
    const { db } = seed({ entity: "DEBTNEXT", line_of_business: "DEBTNEXT" });
    const r = await readCompanyScope(db, null);
    expect(r).toMatchObject({ shared: 3, names_tsi: 1, jev_reads: 2 });
    expect(r.est_tokens).toBeGreaterThan(500);
    expect(r.est_usd).toBeLessThan(0.01);
    expect(db.select().from(library_company_reads).all()).toEqual([]);
  });

  it("keeps an entry unread when Jev gives no answer", async () => {
    const { db } = seed({ entity: "DEBTNEXT", line_of_business: "DEBTNEXT" });
    const r = await readCompanyScope(db, stubJudge({}).judge);
    expect(r).toMatchObject({ jev_reads: 2, failed: 2, neutral: 0 });
    expect(db.select().from(library_company_reads).all().map((x) => x.basis)).toEqual(["names_tsi"]);
  });

  it("names TSI by its name only", () => {
    expect(namesTsi("SOC 2", "TSI completes an audit.")).toBe(true);
    expect(namesTsi("Who are you?", "Transworld Systems has offices in 20 states.")).toBe(true);
    expect(namesTsi("Ethics", "Our statistics team reviews every report.")).toBe(false);
  });
});

describe("the line under Draft all", () => {
  it("says what a branded bid reads, and nothing on a TSI bid", async () => {
    const { db, rfp } = seed({ entity: "DEBTNEXT", line_of_business: "DEBTNEXT" });
    expect(libraryScopeLine(db, rfp.rfp_id)).toBe("Drafts from DebtNext entries only.");
    await readCompanyScope(db, stubJudge({ [ENTRIES.ethics.title]: 0.95 }).judge);
    expect(libraryScopeLine(db, rfp.rfp_id)).toBe("Drafts from DebtNext and shared entries.");
    const arm = db.insert(rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City", lifecycle_state: "drafting", entity: "DEBTNEXT", line_of_business: "ARM" }).returning().get();
    expect(libraryScopeLine(db, arm.rfp_id)).toBe("Drafts from ARM, DebtNext and shared entries.");
    const tsi = db.insert(rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City", lifecycle_state: "drafting", entity: "TSI", line_of_business: "ARM" }).returning().get();
    expect(libraryScopeLine(db, tsi.rfp_id)).toBeNull();
  });
});

describe("drafting a DebtNext bid", () => {
  function gateway() {
    const inputs: Array<Record<string, unknown>> = [];
    const gw = {
      async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
        if (task.id !== "AI-TASK-009") throw new Error("not drafting");
        inputs.push(input as Record<string, unknown>);
        const claims = [{ claim_text: "Records are encrypted.", source_ids: opts.source_reference_ids ?? [], support_class: "direct_source" as const }];
        const output = { status: "ok", failure: null, result: { response_text: "Records are encrypted.", claims, confidence_profile: { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 }, unsupported_inferences: [], required_domain_reviews: [], open_questions: [] } };
        return {
          ai_run_id: `stub-${inputs.length}`,
          output: output as TOutput,
          provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1", retrieval_snapshot_id: opts.retrieval_snapshot_id ?? null, source_reference_ids: opts.source_reference_ids ?? [], generated_at: new Date().toISOString(), human_confirmed: false },
          usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
        };
      },
      async judge(): Promise<JudgeResult> {
        return { adapter: "typesafe", calibrated: true, answers: [], usage: { input_tokens: 1, output_tokens: 0, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-judge" };
      },
    } as unknown as AiGateway;
    return { gw, inputs };
  }

  it("drafts from DebtNext's own entries only, as DebtNext", async () => {
    const { db, ids, rfp } = seed({ entity: "TSI", line_of_business: "DEBTNEXT" });
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your SOC 2 audit and how you encrypt every record.", normalized_requirement: "soc 2 encrypt", category: "security" }).returning().get();
    const { gw, inputs } = gateway();
    const r = await draftResponse(db, gw, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, correlation_id: "c1" });
    expect(r.status).toBe("ok");
    const sent = inputs[0] as { retrieved_sources: Array<{ source_object_id: string }>; bidder: string; branded_bidder?: true };
    expect(sent.retrieved_sources.map((s) => s.source_object_id)).toEqual([ids.debtnext]);
    expect(sent.bidder).toBe("DebtNext");
    expect(sent.branded_bidder).toBe(true);
  });

  it("names the buyer to the drafter, with the short name once a person set one (D-219), and the bid it is (D-247)", async () => {
    const { db, rfp } = seed({ entity: "TSI", line_of_business: "ARM" });
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your reporting to the client.", normalized_requirement: "reporting", category: "reporting" }).returning().get();
    const first = gateway();
    await draftResponse(db, first.gw, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, correlation_id: "c1" });
    expect((first.inputs[0] as { client: unknown }).client).toEqual({ name: "WR Berkley", segment: ARM_WORDS });
    db.update(rfp_opportunities).set({ client_short_name: "WRB" }).run();
    const second = gateway();
    await draftResponse(db, second.gw, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, correlation_id: "c2" });
    expect((second.inputs[0] as { client: unknown }).client).toEqual({ name: "WR Berkley", short_name: "WRB", segment: ARM_WORDS });
    db.update(rfp_opportunities).set({ rfx_type: "itn", account_type: "renewal" }).run();
    const third = gateway();
    await draftResponse(db, third.gw, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, correlation_id: "c3" });
    expect((third.inputs[0] as { client: unknown }).client).toEqual({ name: "WR Berkley", short_name: "WRB", solicitation: "Invitation to Negotiate (ITN)", relationship: "existing_client", segment: ARM_WORDS });
  });

  it("tells the drafter to answer as the bidder only on a branded bid", () => {
    const base = { requirement_id: "r", requirement_text: "q", parent_context: null, retrieved_sources: [], format_constraints: null, drafting_rule: [] };
    const branded = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, bidder: "DebtNext", branded_bidder: true });
    const tsi = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, bidder: "TSI (Transworld Systems Inc.)" });
    expect(branded.system).toContain("every one of the bidder's customers gets it");
    expect(tsi.system).not.toContain("branded_bidder");
    expect(tsi.user).not.toContain("branded_bidder");
  });

  it("asks for the buyer's name only where the client would repeat, and only on an RFP (D-219)", () => {
    const base = { requirement_id: "r", requirement_text: "q", parent_context: null, retrieved_sources: [], format_constraints: null, drafting_rule: [] };
    const short = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, client: { name: "Florida Atlantic University", short_name: "FAU" } });
    const full = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, client: { name: "Florida Atlantic University" } });
    const library = contentRetrievalAndResponseDraftTask.buildPrompt(base);
    expect(short.system).toContain("would repeat within one paragraph, name the buyer as client.short_name");
    expect(short.user).toContain('"short_name": "FAU"');
    expect(full.system).toContain("name the buyer as client.name");
    expect(library.system).not.toContain("client in the JSON half");
    expect(library.user).not.toContain('"client"');
  });

  it("tells the drafter the solicitation's name, the relationship and the line of business only when the RFP has them (D-247)", () => {
    const base = { requirement_id: "r", requirement_text: "q", parent_context: null, retrieved_sources: [], format_constraints: null, drafting_rule: [] };
    const known = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, client: { name: "FAU", solicitation: "Invitation to Negotiate (ITN)", relationship: "existing_client", segment: "healthcare revenue cycle management" } });
    const fresh = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, client: { name: "FAU", relationship: "new_client" } });
    const bare = contentRetrievalAndResponseDraftTask.buildPrompt({ ...base, client: { name: "FAU" } });
    expect(known.system).toContain("client.solicitation is what the buyer calls its document");
    expect(known.system).toContain("answer as the current provider continuing the work");
    expect(known.system).toContain("client.segment is the line of business");
    expect(known.user).toContain('"solicitation": "Invitation to Negotiate (ITN)"');
    expect(fresh.system).toContain("Never write as though TSI already works for them");
    expect(fresh.system).not.toContain("current provider");
    for (const words of ["client.solicitation", "client.relationship", "client.segment"]) expect(bare.system).not.toContain(words);
  });
});
