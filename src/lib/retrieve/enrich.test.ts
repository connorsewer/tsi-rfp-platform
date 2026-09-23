import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, content_items } from "@/lib/domain/schema";
import type { JudgeAnswer } from "@/lib/ai-gateway/contracts";
import type { EnrichDeps } from "./enrich";
import { enrichLibrary } from "./enrich";
import { contentHash } from "./import";

function seed(db: Db) {
  const add = (title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
    db
      .insert(content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...extra })
      .returning()
      .get();
  return {
    mfa: add("Describe your MFA", "TSI enforces multi-factor authentication for remote access.", { usage_count: 50, domain_tags: [] }),
    coi: add("Certificate of Insurance - TSI", "ACORD certificate. Policy period 04/01/2026 to 04/01/2027.", {
      content_type: "attachment",
      origin: "document_library",
      metadata: { shelf: "insurance_and_tax", doc_type_label: "Insurance certificate", valid_through: null },
    }),
    old: add("Old answer", "Retired text.", { trust_status: "archived" }),
  };
}

function fakeDeps(db: Db, costPerSummary = 0.001): EnrichDeps & { calls: { judge: number; summarize: number } } {
  const calls = { judge: 0, summarize: 0 };
  return {
    calls,
    judge: async (_state, questions, opts) => {
      calls.judge++;
      return {
        adapter: "typesafe",
        calibrated: true,
        ai_run_id: `j${calls.judge}`,
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
        answers: questions.map((q): JudgeAnswer =>
          q.id === "topic"
            ? { kind: "choice", id: q.id, choice: "information_security", probabilities: { information_security: 0.91 } }
            : q.id === "lob"
              ? { kind: "choice", id: q.id, choice: "OTHER", probabilities: { OTHER: 0.6 } }
              : { kind: "noul", id: q.id, probability: opts.correlation_id ? 0.2 : 0 },
        ),
      };
    },
    summarize: async (input, opts, d) => {
      calls.summarize++;
      const ai_run_id = `s${calls.summarize}-${input.content_item_id}`;
      d.insert(ai_runs)
        .values({
          ai_run_id,
          correlation_id: opts.correlation_id,
          task_id: "AI-TASK-012",
          task_version: "1.0.0",
          kind: "generate",
          provider: "openai",
          model_id: "gpt-6-luna",
          prompt_hash: "x",
          schema_version: "1.0.0",
          cost_usd: costPerSummary,
          status: "ok",
        })
        .run();
      const doc = input.kind === "document";
      return {
        ai_run_id,
        output: {
          status: "ok",
          result: { summary: `About ${input.title}.`, issuer: doc ? "Acme Insurance" : null, valid_through: doc ? "2027-04-01" : null, effective_date: doc ? "2026-04-01" : null },
          failure: null,
        },
        provenance: {} as never,
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: costPerSummary, latency_ms: 1 },
      };
    },
  };
}

describe("enrichLibrary", () => {
  it("adds confident topics, summaries and document dates, skips retired items, and resumes", async () => {
    const db = openDb(":memory:");
    const items = seed(db);
    const deps = fakeDeps(db);
    const r = await enrichLibrary(db, deps, { concurrency: 1 });
    expect(r.done).toBe(2);
    expect(deps.calls).toEqual({ judge: 2, summarize: 2 });

    const mfa = db.select().from(content_items).where(eq(content_items.content_item_id, items.mfa.content_item_id)).get()!;
    expect(mfa.domain_tags).toContain("information_security");
    expect(mfa.metadata).toMatchObject({ enrichment: { summary: "About Describe your MFA.", topics_added: ["information_security"], lob_suggestion: { value: "OTHER", probability: 0.6 } } });
    expect(mfa.trust_status).toBe("imported_unreviewed");

    const coi = db.select().from(content_items).where(eq(content_items.content_item_id, items.coi.content_item_id)).get()!;
    expect(coi.next_review_due_at).toBe("2027-04-01");
    expect(coi.metadata).toMatchObject({ enrichment: { issuer: "Acme Insurance", valid_through_read: "2027-04-01" } });

    const again = await enrichLibrary(db, deps, { concurrency: 1 });
    expect(again.done).toBe(0);
    expect(again.already_done).toBe(2);
    expect(deps.calls.judge).toBe(2);
  });

  it("stops at the spend cap and the Jev call cap", async () => {
    const db = openDb(":memory:");
    seed(db);
    const pricey = fakeDeps(db, 5);
    const r = await enrichLibrary(db, pricey, { concurrency: 1, maxUsd: 3 });
    expect(r.done).toBe(1);
    expect(r.stopped).toBe("spend_cap");

    const db2 = openDb(":memory:");
    seed(db2);
    const r2 = await enrichLibrary(db2, fakeDeps(db2), { concurrency: 1, maxJudgeCalls: 1 });
    expect(r2.done).toBe(1);
    expect(r2.stopped).toBe("judge_cap");
  });
});
