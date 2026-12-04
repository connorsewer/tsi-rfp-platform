import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, requirements, rfp_opportunities, sme_questions, verification_ledger } from "@/lib/domain/schema";
import type { JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { sourceNotes } from "@/lib/draft/source-notes";
import { sourceStanding } from "@/lib/draft/sources";
import { reindexAll } from "./fts";
import { contentHash } from "./import";
import { rerankWithJudge } from "./rerank";
import { retrieveForRequirement } from "./retrieve";
import type { SearchHit } from "./search";

const hit = (id: string, trust_status: string, usage_count: number, lexical_rank: number): SearchHit => ({
  content_item_id: id,
  title: id,
  content_hash: id,
  trust_status,
  usage_count,
  origin: "responsive_export",
  line_of_business_tags: [],
  domain_tags: [],
  lexical_rank,
  score: null,
  snippet: id,
});

/** A judge that scores each candidate by the `scores` map, keyed by content id. */
const judgeScoring = (hits: SearchHit[], scores: Record<string, number>) => ({
  judge: async (_state: Record<string, unknown>, questions: JudgeQuestion[]): Promise<JudgeResult> => ({
    adapter: "typesafe" as const,
    calibrated: true,
    answers: questions.map((q, i) => ({ kind: "score" as const, id: q.id, score: scores[hits[i].content_item_id] })),
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
    ai_run_id: "run-1",
  }),
});
const opts = { rfp_id: null, correlation_id: "c1" };

describe("Trusted answers first (D-077)", () => {
  it("puts a trusted answer ahead of an unreviewed one the judge read a little higher, and keeps the judge's own score", async () => {
    const hits = [hit("old_unreviewed", "imported_unreviewed", 60, 1), hit("trusted", "approved_trusted", 0, 2)];
    const ranked = await rerankWithJudge(judgeScoring(hits, { old_unreviewed: 4.4, trusted: 4.0 }), "q", hits, opts);
    expect(ranked.map((h) => h.content_item_id)).toEqual(["trusted", "old_unreviewed"]);
    expect(ranked[0].score).toBe(4.0);
  });

  it("still puts a clearly better unreviewed answer first", async () => {
    const hits = [hit("old_unreviewed", "imported_unreviewed", 60, 1), hit("trusted", "approved_trusted", 0, 2)];
    const ranked = await rerankWithJudge(judgeScoring(hits, { old_unreviewed: 5, trusted: 3 }), "q", hits, opts);
    expect(ranked[0].content_item_id).toBe("old_unreviewed");
  });

  it("breaks a tie on approval before use", async () => {
    const hits = [hit("used", "imported_unreviewed", 300, 1), hit("trusted", "approved_trusted", 0, 2)];
    // Equal after the bonus: 4.5 unreviewed against 4.0 trusted.
    const ranked = await rerankWithJudge(judgeScoring(hits, { used: 4.5, trusted: 4.0 }), "q", hits, opts);
    expect(ranked[0].content_item_id).toBe("trusted");
  });

  it("puts the expert's trusted answer to this very question first", async () => {
    const hits = [hit("a", "approved_trusted", 40, 1), hit("b", "imported_unreviewed", 90, 2), hit("expert", "approved_trusted", 0, 3)];
    const ranked = await rerankWithJudge(judgeScoring(hits, { a: 4.6, b: 4.8, expert: 4.4 }), "q", hits, { ...opts, own: new Set(["expert"]) });
    expect(ranked.map((h) => h.content_item_id)).toEqual(["expert", "a", "b"]);
  });

  it("brings an answer written for the requirement into the candidates even when the words don't match, first without a judge", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Regina collections", issuer_name: "City of Regina", line_of_business: "ARM" }).returning().get();
    const req = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your capacity to serve in French.", normalized_requirement: "describe your capacity to serve in french.", category: "operations", source_label: "Q-6" })
      .returning()
      .get();
    const q = db.insert(sme_questions).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, domain: "operations", subject: "French", body: "French?", status: "answered", answer_text: "Our Montreal team handles francophone accounts." }).returning().get();
    const add = (title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
      db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...extra }).returning().get().content_item_id;
    const older = add("Describe your capacity to serve in French", "Bilingual agents are available on request.", { usage_count: 12 });
    const expert = add("Francophone accounts", "Our Montreal team handles francophone accounts.", { origin: "sme_answer", origin_ref: q.sme_question_id, trust_status: "approved_trusted" });
    reindexAll(db);
    const { sources } = await retrieveForRequirement(db, undefined, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, requirement_text: req.requirement_text });
    expect(sources.map((s) => s.content_item_id)).toEqual([expert, older]);
  });

  it("tells the drafter each source's standing in the JSON half", () => {
    const standing = sourceStanding(
      [
        { content_item_id: "e", trust_status: "approved_trusted" },
        { content_item_id: "c", trust_status: "approved_with_conditions" },
        { content_item_id: "u", trust_status: "imported_unreviewed" },
      ],
      new Set(["e"]),
    );
    expect(standing).toEqual([
      { id: "e", standing: "approved", written_for_this_requirement: true },
      { id: "c", standing: "approved_with_conditions" },
      { id: "u", standing: "unreviewed" },
    ]);
    const { system, user } = contentRetrievalAndResponseDraftTask.buildPrompt({
      drafting_rule: [],
      requirement_id: "r1",
      requirement_text: "Describe your capacity to serve in French.",
      parent_context: null,
      retrieved_sources: [{ source_object_type: "content_item", source_object_id: "e", text: "Montreal team." }],
      format_constraints: null,
      source_standing: standing,
    });
    expect(system).toContain("cite an unreviewed source only for what no approved source covers");
    const json = JSON.parse(user.slice("Task input (JSON):\n".length, user.indexOf("\n\n")));
    expect(json.source_standing[0]).toEqual({ id: "e", standing: "approved", written_for_this_requirement: true });
  });

  it("carries an entry's conditions and one-client mark to the drafter", () => {
    const db = openDb(":memory:");
    const add = (title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
      db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...extra }).returning().get();
    const cond = add("Data centres", "Primary site in Ohio.", { trust_status: "approved_with_conditions" });
    db.insert(verification_ledger).values({ content_item_id: cond.content_item_id, from_trust_status: "review_needed", to_trust_status: "approved_with_conditions", actor_id: "nikki", note: "Checked with IT.\nConditions: US clients only." }).run();
    const imported = add("Alert", "Use the 2025 figure.", { usage_conditions: "Healthcare RFPs only." });
    const hash = contentHash("Acme SLA", "Acme gets 99.9%.");
    const client = add("Acme SLA", "Acme gets 99.9%.", { trust_status: "approved_trusted", metadata: { enrichment: { content_hash: hash, client_specific: true } } });
    // Tagged on older text: the mark no longer describes the entry.
    const retagged = add("Old tag", "Now general.", { metadata: { enrichment: { content_hash: "old", client_specific: true } } });
    const plain = add("Plain", "Nothing to honour.", { trust_status: "approved_trusted" });

    const ids = [cond, imported, client, retagged, plain].map((r) => r.content_item_id);
    const notes = sourceNotes(db, ids);
    expect(notes.get(cond.content_item_id)).toEqual({ conditions: "US clients only." });
    expect(notes.get(imported.content_item_id)).toEqual({ conditions: "Healthcare RFPs only." });
    expect(notes.get(client.content_item_id)).toEqual({ one_client: true });
    expect(notes.has(retagged.content_item_id)).toBe(false);
    expect(notes.has(plain.content_item_id)).toBe(false);

    const standing = sourceStanding([cond, client].map((r) => ({ content_item_id: r.content_item_id, trust_status: r.trust_status })), new Set(), notes);
    expect(standing).toEqual([
      { id: cond.content_item_id, standing: "approved_with_conditions", conditions: "US clients only." },
      { id: client.content_item_id, standing: "approved", written_for_one_client: true },
    ]);
    const { system } = contentRetrievalAndResponseDraftTask.buildPrompt({ drafting_rule: [], requirement_id: "r", requirement_text: "Where are your data centres?", parent_context: null, retrieved_sources: [], format_constraints: null, source_standing: standing });
    expect(system).toContain("only where those conditions hold for this requirement");
    expect(system).toContain("never that client's name, figures or terms");
  });
});
