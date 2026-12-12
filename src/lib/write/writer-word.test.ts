import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import { decideProposed } from "@/lib/changes/proposed";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import { openDb } from "@/lib/domain/db";
import { ask_conversations, ask_parts, ask_turns, content_items, people, proposed_changes, requirements, response_items, rfp_opportunities, writer_words } from "@/lib/domain/schema";
import { draftResponse } from "@/lib/draft/draft";
import { reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { outsideSource } from "@/lib/retrieve/outside-sources";
import { writerWordId, writerWordSources } from "@/lib/retrieve/writer-words";
import { editResponse } from "@/lib/review/states";
import { reviseAnswer } from "./answer-revise";
import { askWords, mayGiveWord } from "./writer-word";

// D-591: a writer's own word is a source for their rewrite, kept only while an answer cites it.

type Db = ReturnType<typeof openDb>;
const V1 = "TSI uses Entrust Identity Guard for two-factor authentication for remote users.";
const SAID = "TSI returns accounts placed for collection after six years at no cost to the client.";

const wren: Principal = { person_id: "p-wren", actor_id: "wren.okafor", role: "writer", via: "ask", correlation_id: "turn-2", turn_id: "turn-2" };

/** The drafter's model, scripted: each call answers with the next words, citing the sources it is told to (all, by default). */
function scripted(words: string[], cite: (ids: string[]) => string[] = (ids) => ids) {
  const calls: Array<{ input: unknown; opts: GenerateOptions }> = [];
  const gateway: AiGateway = {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, o: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id === "AI-TASK-013") throw new Error("no expansion in this test");
      calls.push({ input, opts: o });
      const text = words[Math.min(calls.length - 1, words.length - 1)];
      const claims = [{ claim_text: text, source_ids: cite(o.source_reference_ids ?? []), support_class: "direct_source" }];
      const result = { response_text: text, claims, confidence_profile: { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 }, unsupported_inferences: [], required_domain_reviews: [], open_questions: [] };
      return {
        ai_run_id: `run-${calls.length}`,
        output: { status: "ok", failure: null, result } as TOutput,
        provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: o.retrieval_snapshot_id ?? null, source_reference_ids: o.source_reference_ids ?? [], generated_at: new Date().toISOString(), human_confirmed: false },
        usage: { input_tokens: 100, output_tokens: 20, cost_usd: 0.01, latency_ms: 1 },
      };
    },
    async judge(): Promise<JudgeResult> {
      return { adapter: "typesafe", calibrated: true, answers: [], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "judge" };
    },
    embed: undefined as never,
  };
  return { gateway, calls, draft: (db: Db, input: Parameters<typeof draftResponse>[2]) => draftResponse(db, gateway, input) };
}

/** An RFP being drafted with one answer, and a conversation where the writer said `said` and then "yes". */
async function seed(words: string[], opts: { said?: string; cite?: (ids: string[]) => string[] } = {}) {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: "wren.okafor", name: "Wren Okafor" }).run();
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Words", issuer_name: "County of Testing", line_of_business: "TSI_CANADA", lifecycle_state: "drafting" }).returning().get();
  db.insert(content_items)
    .values({ title: "Do you enforce multi-factor authentication?", content_type: "atomic_answer", content_text_or_reference: V1, content_hash: contentHash("mfa", V1), line_of_business_tags: ["TSI_CANADA"], domain_tags: ["information_security"], origin: "responsive_export", usage_count: 7 })
    .run();
  reindexAll(db);
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your multi-factor authentication.", normalized_requirement: "x", category: "security", source_label: "12" }).returning().get();
  const drafter = scripted([V1, ...words], opts.cite);
  const first = await drafter.draft(db, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, correlation_id: "first" });
  if (first.status !== "ok") throw new Error(first.reason);
  const conv = db.insert(ask_conversations).values({ person_id: "p-wren", actor_id: "wren.okafor", scope: "rfp" } as never).returning().get();
  const turn = (turn_id: string, ordinal: number, text: string) => {
    db.insert(ask_turns).values({ turn_id, conversation_id: conv.conversation_id, ordinal, actor_id: "wren.okafor", tier: "reasoning", status: ordinal === 2 ? "running" : "done" }).run();
    db.insert(ask_parts).values({ turn_id, role: "user", step: 0, ordinal: 0, part: { type: "text", text } }).run();
  };
  turn("turn-1", 1, opts.said ?? SAID);
  turn("turn-2", 2, "Yes, add that to #12.");
  const revise = (note: string, who: Principal = wren) => chargeTo(chargeOf(who), () => reviseAnswer(db, who, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, note }, drafter.draft));
  const words_ = () => db.select().from(writer_words).all();
  const rows = () => db.select().from(proposed_changes).all();
  const versions = () => db.select().from(response_items).where(eq(response_items.requirement_id, req.requirement_id)).all();
  return { db, rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, drafter, revise, words: words_, rows, versions };
}

const read = (input: unknown) => ((input as { retrieved_sources?: Array<{ source_object_id: string; text: string }> }).retrieved_sources ?? []);

describe("a writer's word (D-591)", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads what the person said since the last rewrite, so a yes carries the turn before it", async () => {
    const { db, requirement_id } = await seed([]);
    expect(askWords(db, "turn-2", requirement_id)).toBe(`${SAID}\nYes, add that to #12.`);
  });

  it("reads only the asker's own messages in a shared conversation", async () => {
    const { db, requirement_id } = await seed([]);
    db.update(ask_turns).set({ actor_id: "kai.other" }).where(eq(ask_turns.turn_id, "turn-1")).run();
    expect(askWords(db, "turn-2", requirement_id)).toBe("Yes, add that to #12.");
  });

  it("takes a word only from a writer acting as themselves, in Ask or on a page button", () => {
    expect(mayGiveWord(wren)).toBe(true);
    expect(mayGiveWord({ ...wren, via: "button" })).toBe(true);
    expect(mayGiveWord({ ...wren, role: "viewer" })).toBe(false);
    // An agent key or a routine acting for the writer, even when it calls through Ask.
    expect(mayGiveWord({ ...wren, on_behalf_of: "wren.okafor" })).toBe(false);
    expect(mayGiveWord({ ...wren, via: "mcp" })).toBe(false);
  });

  it("records no word for a principal acting on someone's behalf, even in Ask", async () => {
    const { revise, words } = await seed([`${V1} ${SAID}`]);
    await revise("Add the six-year return.", { ...wren, on_behalf_of: "wren.okafor" });
    expect(words()).toEqual([]);
  });

  it("cites the writer's word when no source says it, and keeps it with the rewrite that waits", async () => {
    const { revise, words, rows, drafter } = await seed([`${V1} ${SAID}`]);
    expect(await revise("Add the six-year return at no cost.")).toMatchObject({ proposed: { label: "12" } });
    const [word] = words();
    expect(word).toMatchObject({ actor_id: "wren.okafor", via: "ask", proposed_change_id: rows()[0].proposed_change_id, taken_back_at: null });
    expect(word.words).toContain(SAID);
    const id = writerWordId(word.writer_word_id);
    // Read first, as what a writer said, never the model's wording.
    expect(read(drafter.calls.at(-1)!.input)[0]).toMatchObject({ source_object_id: id });
    expect(rows()[0].provenance?.source_content_item_ids).toContain(id);
    expect(rows()[0].provenance?.sources.find((s) => s.source_object_id === word.writer_word_id)).toMatchObject({ source_object_type: "writer_word" });
  });

  it("keeps no word when the rewrite does not cite it", async () => {
    const { revise, words } = await seed([`${V1} Shorter.`], { cite: (ids) => ids.filter((i) => !i.startsWith("writer_word_")) });
    expect(await revise("Make it shorter.")).toMatchObject({ proposed: { label: "12" } });
    expect(words()).toEqual([]);
  });

  it("keeps no word when the rewrite adds a claim TSI cannot make, whoever says it", async () => {
    const { revise, words, rows } = await seed([`${V1} TSI is HITRUST certified.`], { said: "We are HITRUST certified." });
    const r = await revise("Say we are HITRUST certified.");
    expect(r).toMatchObject({ left: { why: expect.stringContaining("HITRUST") } });
    expect(rows()).toEqual([]);
    expect(words()).toEqual([]);
  });

  it("takes no word from an agent's key or a routine", async () => {
    const { revise, words } = await seed([`${V1} ${SAID}`]);
    await revise("Add the six-year return.", { ...wren, via: "mcp", on_behalf_of: "wren.okafor" });
    expect(words()).toEqual([]);
  });

  it("joins later drafts only while the answer cites it and it is not taken back, and Undo puts it back", async () => {
    const { db, rfp_id, requirement_id, revise, words, rows } = await seed([`${V1} ${SAID}`]);
    await revise("Add the six-year return at no cost.");
    const scope = { rfp_id, requirement_id };
    // Waiting, not yet the answer: later drafts do not read it.
    expect(writerWordSources(db, scope)).toEqual([]);
    decideProposed(db, { change_id: rows()[0].proposed_change_id, decision: "accepted", actor_id: "wren.okafor", rfp_id });
    const id = writerWordId(words()[0].writer_word_id);
    expect(writerWordSources(db, scope).map((h) => h.content_item_id)).toEqual([id]);

    const taken = await runAction(REGISTRY.writer_word_set_standing, { ...wren, via: "button", turn_id: undefined }, { rfp_id, word_id: id, taken_back: true }, { db });
    expect(taken).toMatchObject({ ok: true });
    expect(writerWordSources(db, scope)).toEqual([]);
    expect(outsideSource(db, id)?.trust_detail).toMatch(/^Taken back by Wren Okafor/);
    await runAction(REGISTRY.writer_word_set_standing, { ...wren, via: "button", turn_id: undefined }, { rfp_id, word_id: id, taken_back: false }, { db });
    expect(writerWordSources(db, scope).map((h) => h.content_item_id)).toEqual([id]);
  });

  it("leaves a taken-back word out of the next rewrite of the answer that cites it", async () => {
    const { db, rfp_id, revise, words, rows, drafter } = await seed([`${V1} ${SAID}`, `${V1} Shorter.`]);
    await revise("Add the six-year return at no cost.");
    decideProposed(db, { change_id: rows()[0].proposed_change_id, decision: "accepted", actor_id: "wren.okafor", rfp_id });
    const id = writerWordId(words()[0].writer_word_id);
    await runAction(REGISTRY.writer_word_set_standing, { ...wren, via: "button", turn_id: undefined }, { rfp_id, word_id: id, taken_back: true }, { db });
    await revise("Make it shorter.", { ...wren, turn_id: undefined, correlation_id: "page-1", via: "button" });
    expect(read(drafter.calls.at(-1)!.input).map((s) => s.source_object_id)).not.toContain(id);
  });

  it("leaves a word out of later rewrites once an accepted rewrite stopped citing it", async () => {
    let n = 0;
    // The third call is the second rewrite: it drops the word.
    const cite = (ids: string[]) => (++n === 3 ? ids.filter((i) => !i.startsWith("writer_word_")) : ids);
    const { db, rfp_id, revise, words, rows, drafter } = await seed([`${V1} ${SAID}`, V1, `${V1} Formal.`], { cite });
    const page = (c: string) => ({ ...wren, turn_id: undefined, correlation_id: c, via: "button" as const });
    await revise("Add the six-year return at no cost.");
    const id = writerWordId(words()[0].writer_word_id);
    decideProposed(db, { change_id: rows()[0].proposed_change_id, decision: "accepted", actor_id: "wren.okafor", rfp_id });
    await revise("Take out the six-year return.", page("page-1"));
    decideProposed(db, { change_id: rows().find((c) => c.decision === "pending")!.proposed_change_id, decision: "accepted", actor_id: "wren.okafor", rfp_id });
    expect(read(drafter.calls.at(-1)!.input).map((s) => s.source_object_id)).toContain(id);
    await revise("Make it more formal.", page("page-2"));
    expect(read(drafter.calls.at(-1)!.input).map((s) => s.source_object_id)).not.toContain(id);
  });

  it("keeps the note typed into Revise on Answers as the writer's word only when the new version cites it", async () => {
    const page = { ...wren, turn_id: undefined, correlation_id: "page-1", via: "button" as const };
    const kept = await seed([`${V1} ${SAID}`]);
    const r = await runAction(REGISTRY.answer_revise_version, page, { rfp_id: kept.rfp_id, requirement_id: kept.requirement_id, note: SAID }, { db: kept.db, gateway: kept.drafter.gateway });
    expect(r).toMatchObject({ ok: true });
    expect(kept.words()).toEqual([expect.objectContaining({ via: "page", words: SAID, proposed_change_id: null })]);
    expect(kept.versions().at(-1)!.source_content_item_ids).toContain(writerWordId(kept.words()[0].writer_word_id));

    const dropped = await seed([`${V1} Shorter.`], { cite: (ids) => ids.filter((i) => !i.startsWith("writer_word_")) });
    await runAction(REGISTRY.answer_revise_version, page, { rfp_id: dropped.rfp_id, requirement_id: dropped.requirement_id, note: "Make it shorter." }, { db: dropped.db, gateway: dropped.drafter.gateway });
    expect(dropped.versions()).toHaveLength(2);
    expect(dropped.words()).toEqual([]);
  });

  it("redoes a moved-on rewrite with the word it cited, and takes no new one", async () => {
    const { db, revise, words, rows, versions, drafter, rfp_id } = await seed([`${V1} ${SAID}`, `Redrawn. ${SAID}`]);
    await revise("Add the six-year return at no cost.");
    const id = writerWordId(words()[0].writer_word_id);
    editResponse(db, { response_item_id: versions()[0].response_item_id, response_text: `# Terms\n\n${V1}`, actor_id: "wren.okafor" });
    const r = await runAction(REGISTRY.answer_redo, wren, { rfp_id, change_id: rows()[0].proposed_change_id }, { db, gateway: drafter.gateway });
    expect(r).toMatchObject({ proposed: { label: "12" } });
    expect(read(drafter.calls.at(-1)!.input)[0]).toMatchObject({ source_object_id: id });
    expect(words()).toHaveLength(1);
    const waiting = rows().find((c) => c.decision === "pending")!;
    expect(words()[0].proposed_change_id).toBe(waiting.proposed_change_id);
  });
});
