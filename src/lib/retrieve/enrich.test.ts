import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, content_items, domain_owners, people } from "@/lib/domain/schema";
import type { JudgeAnswer } from "@/lib/ai-gateway/contracts";
import type { EnrichDeps } from "./enrich";
import { enrichLibrary, judgeQuestions } from "./enrich";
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
            : q.id === "stale"
              ? { kind: "choice", id: q.id, choice: "likely_stale", probabilities: { likely_stale: 0.95, current: 0.05 } }
            : q.kind === "choice" && q.id === "subject"
              ? { kind: "choice", id: q.id, choice: q.options[0], probabilities: { [q.options[0]]: 0.8 } }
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
          result: {
            summary: `About ${input.title}.`,
            issuer: doc ? "Acme Insurance" : null,
            valid_through: doc ? "2027-04-01" : null,
            effective_date: doc ? "2026-04-01" : null,
            question: input.kind === "answer" ? "Do you require multi-factor authentication?" : null,
          },
          failure: null,
        },
        provenance: {} as never,
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: costPerSummary, latency_ms: 1 },
      };
    },
  };
}

describe("enrichLibrary", () => {
  it("leaves an entry someone edited while its read ran as they wrote it (adversarial H6)", async () => {
    const db = openDb(":memory:");
    const items = seed(db);
    const deps = fakeDeps(db);
    const summarize = deps.summarize;
    deps.summarize = async (input, opts, d) => {
      const out = await summarize(input, opts, d);
      if (input.content_item_id === items.mfa.content_item_id) {
        const body = "Edited by a person mid-run.";
        d.update(content_items)
          .set({ content_text_or_reference: body, content_hash: contentHash(items.mfa.title, body), metadata: { edited_in_app: { at: "now" } } })
          .where(eq(content_items.content_item_id, items.mfa.content_item_id))
          .run();
      }
      return out;
    };
    const r = await enrichLibrary(db, deps, { concurrency: 1 });
    expect(r.skipped_changed).toBe(1);
    const mfa = db.select().from(content_items).where(eq(content_items.content_item_id, items.mfa.content_item_id)).get()!;
    expect(mfa.content_text_or_reference).toBe("Edited by a person mid-run.");
    expect(mfa.metadata).toEqual({ edited_in_app: { at: "now" } });
    expect(mfa.domain_tags).toEqual([]);
  });

  it("adds confident topics, summaries and document dates, skips retired items, and resumes", async () => {
    const db = openDb(":memory:");
    const items = seed(db);
    const deps = fakeDeps(db);
    const r = await enrichLibrary(db, deps, { concurrency: 1 });
    expect(r.done).toBe(2);
    // The tagging read and the library's one out-of-date read, per item.
    expect(deps.calls).toEqual({ judge: 4, summarize: 2 });
    expect(r.out_of_date).toBe(2);

    const mfa = db.select().from(content_items).where(eq(content_items.content_item_id, items.mfa.content_item_id)).get()!;
    expect(mfa.domain_tags).toContain("information_security");
    expect(mfa.metadata).toMatchObject({ enrichment: { summary: "About Describe your MFA.", topics_added: ["information_security"], lob_suggestion: { value: "OTHER", probability: 0.6 } } });
    expect(mfa.trust_status).toBe("imported_unreviewed");
    expect(mfa.metadata).toMatchObject({ stale_read: { content_hash: mfa.content_hash, probability: 0.95, calibrated: true } });

    const coi = db.select().from(content_items).where(eq(content_items.content_item_id, items.coi.content_item_id)).get()!;
    expect(coi.next_review_due_at).toBe("2027-04-01T12:00:00.000Z");
    expect(coi.metadata).toMatchObject({ enrichment: { issuer: "Acme Insurance", valid_through_read: "2027-04-01" } });

    const again = await enrichLibrary(db, deps, { concurrency: 1 });
    expect(again.done).toBe(0);
    expect(again.already_done).toBe(2);
    expect(deps.calls.judge).toBe(4);
  });

  it("gives an unreviewed answer whose title isn't a question the plain question, reads the expert subject, and asks about the bid it was written for (D-045)", async () => {
    const db = openDb(":memory:");
    const items = seed(db);
    const dani = db.insert(people).values({ name: "Dani Smathers", department: "InfoSec" }).returning().get();
    db.insert(domain_owners).values({ person_id: dani.person_id, domain: "information_security", subdomain: "Information security: policies", role_type: "primary" }).run();
    const questions: string[] = [];
    const deps = fakeDeps(db);
    const judge = deps.judge;
    deps.judge = (state, qs, opts, d) => (questions.push(...qs.map((q) => q.question)), judge(state, qs, opts, d));
    db.update(content_items).set({ metadata: { written_for: ["CarMax"], alternate_questions: "MFA?" } }).where(eq(content_items.content_item_id, items.mfa.content_item_id)).run();
    const r = await enrichLibrary(db, deps, { concurrency: 1 });
    expect(r.retitled).toBe(1);
    const mfa = db.select().from(content_items).where(eq(content_items.content_item_id, items.mfa.content_item_id)).get()!;
    expect(mfa.title).toBe("Do you require multi-factor authentication?");
    expect(mfa.content_hash).toBe(contentHash(mfa.title, mfa.content_text_or_reference));
    expect(mfa.metadata).toMatchObject({
      retitled: { from: "Describe your MFA", to: "Do you require multi-factor authentication?" },
      alternate_questions: "MFA?\nDescribe your MFA",
      enrichment: { subject_suggestion: { value: "Information security: policies", probability: 0.8 }, content_hash: mfa.content_hash },
    });
    expect(questions.some((q) => q.includes("first written for a bid to CarMax"))).toBe(true);
    // Titled, it counts as done: a second run asks nothing.
    expect((await enrichLibrary(db, deps, { concurrency: 1 })).done).toBe(0);
    // A document keeps its title, and the subject question only appears with a map.
    expect(db.select().from(content_items).where(eq(content_items.content_item_id, items.coi.content_item_id)).get()!.title).toBe("Certificate of Insurance - TSI");
    expect(judgeQuestions(false, true).map((q) => q.id)).not.toContain("subject");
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
