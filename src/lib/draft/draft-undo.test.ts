import { recordEvent } from "@/lib/domain/events";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { SpendCeilingError, type AiGateway, type AiRunResult, type AiTask, type GenerateOptions, type JudgeResult } from "@/lib/ai-gateway/contracts";
import { drain } from "@/lib/chain/queue";
import { chargeTo } from "@/lib/domain/charge";
import { openDb, type Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import * as S from "@/lib/domain/schema";
import { CHECKS_KIND } from "@/lib/draft/check-answer";
import { NOT_CHECKED } from "@/lib/draft/citation-check";
import { draftResponse } from "@/lib/draft/draft";
import { personNote } from "@/lib/draft/revise";
import { stopDrafting, stopDraftingAs } from "@/lib/draft/batch";
import { contentHash } from "@/lib/retrieve/import";
import { reindexAll } from "@/lib/retrieve/fts";
import { batch, propose } from "@/lib/changes/proposed";
import { editResponse, sendBack } from "@/lib/review/states";
import { sha256Hex } from "@/lib/text/hash";
import { cleanAnswerIds } from "@/lib/write/clean-approve";
import { diff, snapshot } from "@/lib/ask/eval/run";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn, undoViews } from "@/lib/ask/undo";

// Draft all from a card, and Undo this turn withdrawing what it drafted. Ask acts here.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer" } as const;
const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "neil-1" };
const QUESTIONS = ["Describe your multi-factor authentication.", "Describe your role-based access control.", "Describe your encryption at rest."];

/** A stand-in model: every draft says the same two sentences from the sources it was given; every other call finds nothing. */
const gateway: AiGateway = {
  async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, _input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
    if (task.id !== "AI-TASK-009") throw new Error("not in this test");
    const claims = [{ claim_text: "TSI uses two-factor authentication for remote users.", source_ids: opts.source_reference_ids ?? [], support_class: "direct_source" }];
    const result = {
      response_text: claims[0].claim_text,
      claims,
      confidence_profile: { source_support: 0.9, requirement_coverage: 0.95, freshness: 0.9, promise_risk: 0.9, overall: 0.9 },
      unsupported_inferences: [],
      required_domain_reviews: [],
      open_questions: [],
    };
    return {
      ai_run_id: `stub-${Math.random()}`,
      output: { status: "ok", failure: null, result } as TOutput,
      provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: opts.retrieval_snapshot_id ?? null, source_reference_ids: opts.source_reference_ids ?? [], generated_at: new Date().toISOString(), human_confirmed: false },
      usage: { input_tokens: 100, output_tokens: 20, cost_usd: 0.01, latency_ms: 1 },
    };
  },
  async judge(): Promise<JudgeResult> {
    return { adapter: "typesafe", calibrated: true, answers: [], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-judge" };
  },
} as AiGateway;

/**
 * An RFP in drafting with three security questions under one heading, and two library answers to
 * draft them from. `asked_twice` adds the first question again in the same words, which Draft all
 * answers with a copy of the first one's draft (D-124).
 */
function setup(opts: { asked_twice?: true } = {}) {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-joanna", name: "Joanna Neal" }, { person_id: "p-neil", name: "Neil Brooks" }]).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", line_of_business: "TSI_CANADA", submission_deadline: "2026-10-30T22:00:00.000Z" }).returning().get().rfp_id;
  for (const [title, body] of [
    ["Do you enforce multi-factor authentication?", "TSI uses Entrust Identity Guard for two-factor authentication for remote users."],
    ["Describe your role-based access control model", "Access is granted by role, on least privilege and need to know."],
  ])
    db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), line_of_business_tags: ["TSI_CANADA"], domain_tags: ["information_security"], origin: "responsive_export" }).run();
  reindexAll(db);
  const row = (ordinal: number, text: string, kind: "question" | "heading", label: string) =>
    db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security", kind, heading_level: kind === "heading" ? 1 : null, source_label: label }).returning().get();
  const heading = row(0, "Security", "heading", "1");
  const questions = [...QUESTIONS, ...(opts.asked_twice ? [QUESTIONS[0]] : [])].map((q, i) => row(i + 1, q, "question", `1.0${i + 1}`));
  return { db, rfp_id, heading, questions };
}

type Setup = ReturnType<typeof setup>;

/** A finished turn of Joanna's, and Joanna as Ask in it. */
function turnOf(db: Db, rfp_id: string) {
  const base: Principal = { ...JOANNA, via: "ask", correlation_id: "ask.joanna.neal" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Draft" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Draft what's still empty." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { turn_id: started.turn_id, conversation_id: opened.conversation.conversation_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } as Principal };
}

const DRAFT_ALL = REGISTRY.draft_all as unknown as ActionDef;
const atPanel: Principal = { ...JOANNA, via: "ask", correlation_id: "press-1" };
const atButton: Principal = { ...JOANNA, via: "button", correlation_id: "undo-1" };

/** Ask makes the Draft all card in the turn, Joanna presses it, and the run drafts every question. */
async function draftAllOnACard(s: Setup) {
  const t = turnOf(s.db, s.rfp_id);
  const card = await mintCard(s.db, DRAFT_ALL, t.asAsk, { rfp_id: s.rfp_id });
  if (!card.ok) throw new Error(card.message);
  const pressed = await press(s.db, atPanel, { card_id: card.card_id, decision: "accepted" }, undefined, gateway);
  expect(pressed).toMatchObject({ ok: true, message: `Drafting ${s.questions.length} answers in the background. The Draft page shows each as it lands; Stop there ends the run after the current draft.` });
  await drain(s.db);
  return { ...t, card };
}

const answerOf = (db: Db, requirement_id: string, version?: number) =>
  db.select().from(S.response_items).where(and(eq(S.response_items.requirement_id, requirement_id), version ? eq(S.response_items.version, version) : undefined)).get();
const eventsOf = (db: Db, type: WorkflowEventType) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).all();

describe("Draft all on a card", () => {
  it("says how many it drafts, what that costs and who pays, and refuses as the button does", async () => {
    const s = setup();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const card = await mintCard(s.db, DRAFT_ALL, asAsk, { rfp_id: s.rfp_id });
    expect(card).toMatchObject({ ok: true, says: expect.stringMatching(/^Draft the 3 answers that have no draft yet, about \$\d+\.\d{2,3}, charged to you$/) });

    // A run already going, and nothing left to draft, make no card.
    await press(s.db, atPanel, { card_id: (card as { card_id: string }).card_id, decision: "accepted" }, undefined, gateway);
    expect(await mintCard(s.db, DRAFT_ALL, asAsk, { rfp_id: s.rfp_id })).toMatchObject({ ok: false, message: "A drafting run is already going. Its progress is on the Draft page." });
    await drain(s.db);
    expect(await mintCard(s.db, DRAFT_ALL, asAsk, { rfp_id: s.rfp_id })).toMatchObject({ ok: false, message: "Every question the library can answer has a draft." });
  });

  it("moves on when the questions it would draft change before the press", async () => {
    const s = setup();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const card = await mintCard(s.db, DRAFT_ALL, asAsk, { rfp_id: s.rfp_id });
    // Neil drafts one by hand before Joanna presses: the card said three.
    await draftResponse(s.db, gateway, { rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id, correlation_id: "neil-draft" });
    expect(await press(s.db, atPanel, { card_id: (card as { card_id: string }).card_id, decision: "accepted" }, undefined, gateway)).toMatchObject({ ok: false, code: "moved_on" });
    expect(s.db.select().from(S.jobs).all()).toEqual([]);
  });

  it("runs on the card's turn: each draft is Joanna's, via Ask, with what Undo checks", async () => {
    const s = setup();
    const { turn_id } = await draftAllOnACard(s);
    expect(s.db.select().from(S.jobs).get()?.payload).toMatchObject({ spend_owner: "joanna.neal", via: "ask", turn_id });
    const drafted = eventsOf(s.db, "response_item.drafted");
    expect(drafted).toHaveLength(3);
    for (const e of drafted) {
      const answer = s.db.select().from(S.response_items).where(eq(S.response_items.response_item_id, e.related_object_id!)).get()!;
      expect(e).toMatchObject({ actor_type: "user", actor_id: "joanna.neal" });
      expect(e.metadata).toMatchObject({ via: "ask", turn_id, text_sha256: sha256Hex(answer.response_text), requirement_status_before: "unreviewed" });
      expect(e.metadata.marked).toBeUndefined();
    }
    // Nothing is approved; the checks that ran are the system's, under the turn but never Joanna's.
    expect(s.db.select({ s: S.response_items.status }).from(S.response_items).all().every((r) => r.s !== "approved" && r.s !== "final")).toBe(true);
    expect(eventsOf(s.db, "response_item.governance_checked").every((e) => e.actor_type === "system")).toBe(true);
  });

  it("says the conversation read outside text on every draft it writes", async () => {
    const s = setup();
    const t = turnOf(s.db, s.rfp_id);
    s.db.update(S.ask_conversations).set({ marked_at: new Date().toISOString() }).where(eq(S.ask_conversations.conversation_id, t.conversation_id)).run();
    const card = await mintCard(s.db, DRAFT_ALL, { ...t.asAsk, marked: true }, { rfp_id: s.rfp_id });
    await press(s.db, atPanel, { card_id: (card as { card_id: string }).card_id, decision: "accepted" }, undefined, gateway);
    await drain(s.db);
    expect(s.db.select().from(S.jobs).get()?.payload).toMatchObject({ turn_id: t.turn_id, marked: true });
    expect(eventsOf(s.db, "response_item.drafted").map((e) => e.metadata.marked)).toEqual([true, true, true]);
    expect(eventsOf(s.db, "proposed_change.accepted")[0].metadata).toMatchObject({ marked: true });
  });

  it("from the page's button, runs as it always has: no turn, and the drafter's own events", async () => {
    const s = setup();
    const r = await runAction(DRAFT_ALL, { ...JOANNA, via: "button", correlation_id: "b-1" }, { rfp_id: s.rfp_id }, { db: s.db, gateway });
    expect(r).toMatchObject({ ok: true, message: "Drafting 3 in the background. This page updates as each one lands, and Stop ends the run after the current draft." });
    await drain(s.db);
    expect(s.db.select().from(S.jobs).get()?.payload).toEqual({ spend_owner: "joanna.neal", via: "button", queued: 3 });
    for (const e of eventsOf(s.db, "response_item.drafted")) {
      expect(e).toMatchObject({ actor_type: "system", actor_id: "draft.draftResponse" });
      expect(Object.keys(e.metadata).sort()).toEqual(["cited_source_count", "rejected_source_ids", "required_reviews", "requirement_id", "requirement_status_before", "stale_source_ids", "text_sha256", "version", "via"]);
    }
  });
});

describe("a question asked twice", () => {
  it("is copied as the person in a turn, and Undo takes the copy back before the answer it copied", async () => {
    const s = setup({ asked_twice: true });
    const { turn_id } = await draftAllOnACard(s);
    const copy = eventsOf(s.db, "response_item.drafted").find((e) => typeof e.metadata.from_response_item_id === "string")!;
    expect(copy).toMatchObject({ actor_type: "user", actor_id: "joanna.neal" });
    expect(copy.metadata).toMatchObject({ turn_id, requirement_status_before: "unreviewed", text_sha256: expect.any(String) });
    const undone = undoTurn(s.db, atButton, turn_id) as { reversed: string[]; kept: unknown[] };
    expect(undone).toMatchObject({ ok: true, message: "Undid 4 changes.", kept: [] });
    expect(undone.reversed[0]).toBe("Copied the same answer into 1.04");
    // The copy cited its original's sources; they went with the original, never before it.
    expect(s.db.select().from(S.response_items).all()).toEqual([]);
  });

  it("keeps the answer a kept copy was made from", async () => {
    const s = setup({ asked_twice: true });
    const { turn_id } = await draftAllOnACard(s);
    sendBack(s.db, { response_item_id: answerOf(s.db, s.questions[3].requirement_id)!.response_item_id, reason: "Say it in our words.", actor_id: "neil.brooks" });
    const undone = undoTurn(s.db, atButton, turn_id) as { kept: { what: string; why: string }[] };
    expect(undone.kept).toEqual([
      { what: "Copied the same answer into 1.04", why: "Someone worked on it since, so it stays." },
      { what: "Drafted 1.01", why: "Another answer was copied from it, so it stays." },
    ]);
    expect(answerOf(s.db, s.questions[0].requirement_id)?.source_reference_ids.length).toBeGreaterThan(0);
    for (const id of answerOf(s.db, s.questions[0].requirement_id)!.source_reference_ids) expect(s.db.select().from(S.source_references).where(eq(S.source_references.source_reference_id, id)).get()).toBeDefined();
  });

  it("is copied by the page's Draft all exactly as before", async () => {
    const s = setup({ asked_twice: true });
    await runAction(DRAFT_ALL, { ...JOANNA, via: "button", correlation_id: "b-1" }, { rfp_id: s.rfp_id }, { db: s.db, gateway });
    await drain(s.db);
    const copy = eventsOf(s.db, "response_item.drafted").find((e) => typeof e.metadata.from_response_item_id === "string")!;
    expect(copy).toMatchObject({ actor_type: "system", actor_id: "draft.sameQuestion" });
    // Where the copy came from is its `source`, so how the press arrived (`via`) does not write over it.
    expect(Object.keys(copy.metadata).sort()).toEqual(["from_requirement_id", "from_response_item_id", "from_version", "requirement_id", "requirement_status_before", "source", "text_sha256", "version", "via"]);
    expect(copy.metadata).toMatchObject({ source: "same_question", via: "button" });
  });
});

describe("Undo this turn after Draft all", () => {
  it("withdraws every draft nobody has touched, puts each question back, and keeps the record", async () => {
    const s = setup();
    const { turn_id } = await draftAllOnACard(s);
    const before = snapshot(s.db);
    const drafted = eventsOf(s.db, "response_item.drafted");
    const own = s.db.select().from(S.source_references).where(eq(S.source_references.captured_by, "draft.draftResponse")).all();
    expect(own.length).toBeGreaterThan(0);
    expect(undoViews(s.db, JOANNA, [turn_id])).toEqual({ [turn_id]: { open: 3, undone: 0 } });

    const undone = undoTurn(s.db, atButton, turn_id);
    expect(undone).toMatchObject({ ok: true, message: "Undid 3 changes.", kept: [] });
    expect((undone as { reversed: string[] }).reversed.sort()).toEqual(["Drafted 1.01", "Drafted 1.02", "Drafted 1.03"]);

    expect(s.db.select().from(S.response_items).all()).toEqual([]);
    expect(s.db.select().from(S.source_references).where(eq(S.source_references.captured_by, "draft.draftResponse")).all()).toEqual([]);
    expect(s.db.select({ s: S.requirements.status }).from(S.requirements).where(eq(S.requirements.kind, "question")).all().map((r) => r.s)).toEqual(["unreviewed", "unreviewed", "unreviewed"]);
    // The drafted events stay and each withdrawal names the one it reverses; what the run read stays too.
    expect(eventsOf(s.db, "response_item.drafted")).toEqual(drafted);
    const withdrawn = eventsOf(s.db, "response_item.draft_withdrawn");
    expect(withdrawn.map((e) => e.metadata.reverses).sort()).toEqual(drafted.map((e) => e.event_id).sort());
    for (const e of withdrawn) {
      expect(e).toMatchObject({ actor_id: "joanna.neal", reason: "Undo this turn in Ask put this back." });
      expect(e.metadata).toMatchObject({ via: "ask", undoes_turn: turn_id, reverses_type: "response_item.drafted" });
      expect(e.metadata.turn_id).toBeUndefined();
    }
    expect(snapshot(s.db).get("retrieval_snapshots")).toEqual(before.get("retrieval_snapshots"));
    expect(undoViews(s.db, JOANNA, [turn_id])).toEqual({ [turn_id]: { open: 0, undone: 3 } });
  });

  // Each way a draft can be touched after the run keeps that draft, and only that one.
  const TOUCHES: Record<string, { touch: (s: Setup, answer: typeof S.response_items.$inferSelect) => void | Promise<void>; why: string }> = {
    "a newer version": { touch: (s, a) => void editResponse(s.db, { response_item_id: a.response_item_id, response_text: "Neil's words.", actor_id: "neil.brooks" }), why: "A newer version was saved since, so it stays." },
    "words changed in place": { touch: (s, a) => void s.db.update(S.response_items).set({ response_text: "Changed in place." }).where(eq(S.response_items.response_item_id, a.response_item_id)).run(), why: "Its words changed since, so it stays." },
    "approved": { touch: (s, a) => void s.db.update(S.response_items).set({ status: "approved", owner_approved_at: new Date().toISOString() }).where(eq(S.response_items.response_item_id, a.response_item_id)).run(), why: "It was approved since, so it stays." },
    "sent back": { touch: (s, a) => void sendBack(s.db, { response_item_id: a.response_item_id, reason: "Name the vendor.", actor_id: "neil.brooks" }), why: "Someone worked on it since, so it stays." },
    "new words proposed": {
      touch: (s, a) =>
        void batch(s.db, propose(s.db, { rfp_id: s.rfp_id, source: "writer", actor_id: "neil.brooks", proposals: [{ target_type: "response_item", target_id: a.requirement_id, base_version: 1, base_text: a.response_text, current_version: 1, proposed_text: "Other words." }] })),
      why: "New words were proposed for it since, so it stays.",
    },
    // D-447: a proposal written before the rule, under an id the record then held as Signet's, gives the same answer.
    "new words proposed, recorded as Signet's": {
      touch: (s, a) =>
        void batch(s.db, propose(s.db, { rfp_id: s.rfp_id, source: "writer", actor_id: "olden.writer", proposals: [{ target_type: "response_item", target_id: a.requirement_id, base_version: 1, base_text: a.response_text, current_version: 1, proposed_text: "Other words." }] })),
      why: "New words were proposed for it since, so it stays.",
    },
    // D-447: an agent's or the CRM's event after the draft keeps it, as a person's does.
    "an agent's event": { touch: (s, a) => void recordEvent(s.db, { correlation_id: "agent-1", rfp_id: s.rfp_id, event_type: "response_item.edited", actor_id: "agent.bid-assistant", related_object_type: "response_item", related_object_id: a.response_item_id }), why: "Someone worked on it since, so it stays." },
    "the CRM's event": { touch: (s, a) => void recordEvent(s.db, { correlation_id: "crm-1", rfp_id: s.rfp_id, event_type: "response_item.edited", actor_id: "crm.sync", related_object_type: "response_item", related_object_id: a.response_item_id }), why: "Someone worked on it since, so it stays." },
    "an outcome mark": { touch: (s, a) => void s.db.insert(S.answer_outcome_marks).values({ rfp_id: s.rfp_id, requirement_id: a.requirement_id, response_item_id: a.response_item_id, mark: "reuse", marked_by: "neil.brooks" }).run(), why: "Its outcome was marked since, so it stays." },
    "an expert question": { touch: (s, a) => void s.db.insert(S.sme_questions).values({ rfp_id: s.rfp_id, requirement_id: a.requirement_id, response_item_id: a.response_item_id, domain: "information_security", subject: "MFA", body: "Which methods?" }).run(), why: "An expert was asked about it, so it stays." },
  };

  for (const [name, t] of Object.entries(TOUCHES)) {
    it(`keeps a draft with ${name} since, and withdraws the others`, async () => {
      const s = setup();
      const { turn_id } = await draftAllOnACard(s);
      const touched = s.questions[1];
      await t.touch(s, answerOf(s.db, touched.requirement_id)!);
      const undone = undoTurn(s.db, atButton, turn_id);
      expect(undone).toMatchObject({ ok: true, message: "Undid 2 changes. 1 change stays.", kept: [{ what: "Drafted 1.02", why: t.why }] });
      expect(answerOf(s.db, touched.requirement_id)).toBeDefined();
      for (const q of [s.questions[0], s.questions[2]]) expect(answerOf(s.db, q.requirement_id)).toBeUndefined();
    });
  }

  it("keeps every draft once the RFP was exported since: any of them may be in a file someone has", async () => {
    const s = setup();
    const { turn_id } = await draftAllOnACard(s);
    s.db.insert(S.workflow_events).values({ rfp_id: s.rfp_id, correlation_id: "x-1", event_type: "export.word_downloaded", actor_type: "user", actor_id: "neil.brooks" }).run();
    const undone = undoTurn(s.db, atButton, turn_id) as { kept: { why: string }[] };
    expect(undone).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing this turn changed can be undone from here. Each change below says why. Change it on its page instead." });
    expect(undone.kept.map((k) => k.why)).toEqual(Array(3).fill("The RFP was exported since, so this draft may be in a file someone has. It stays."));
  });

  it("keeps the drafts in a section marked ready since", async () => {
    const s = setup();
    const { turn_id } = await draftAllOnACard(s);
    expect(await runAction(REGISTRY.section_mark_ready as unknown as ActionDef, NEIL, { rfp_id: s.rfp_id, section_id: s.heading.requirement_id }, { db: s.db })).toMatchObject({ ok: true });
    const undone = undoTurn(s.db, atButton, turn_id) as { kept: { why: string }[] };
    expect(undone).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing this turn changed can be undone from here. Each change below says why. Change it on its page instead." });
    expect(undone.kept.map((k) => k.why)).toEqual(Array(3).fill("Its section was marked ready since, so it stays."));
  });

  it("waits while the run is still drafting, and once stopped, takes back what it drafted", async () => {
    const s = setup();
    const t = turnOf(s.db, s.rfp_id);
    const card = await mintCard(s.db, DRAFT_ALL, t.asAsk, { rfp_id: s.rfp_id });
    await press(s.db, atPanel, { card_id: (card as { card_id: string }).card_id, decision: "accepted" }, undefined, gateway);
    const STILL = { ok: false, code: "invalid_input", message: "Nothing was undone: Draft all is still running. Stop it first, then undo it." };
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject(STILL);
    expect(stopDrafting(s.db, s.rfp_id)).toBe(true);
    await drain(s.db);
    expect(undoTurn(s.db, atButton, t.turn_id)).not.toMatchObject(STILL);
    expect(s.db.select().from(S.response_items).all()).toEqual([]);
  });

  it("counts a stopped run still finishing its draft as running, and a worker gone quiet as stopped", () => {
    const s = setup();
    const t = turnOf(s.db, s.rfp_id);
    const now = new Date().toISOString();
    const job = s.db.insert(S.jobs).values({ kind: "drafting", rfp_id: s.rfp_id, correlation_id: "d-1", status: "cancelled", payload: { spend_owner: "joanna.neal", via: "ask", turn_id: t.turn_id }, started_at: now, heartbeat_at: now }).returning().get();
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ message: "Nothing was undone: Draft all is still running. Stop it first, then undo it." });
    s.db.update(S.jobs).set({ status: "running", heartbeat_at: "2026-01-01T00:00:00.000Z" }).where(eq(S.jobs.job_id, job.job_id)).run();
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
    // Another turn's run never holds this one.
    s.db.update(S.jobs).set({ heartbeat_at: now, payload: { spend_owner: "joanna.neal", via: "ask", turn_id: "another-turn" } }).where(eq(S.jobs.job_id, job.job_id)).run();
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
  });

  it("never withdraws a draft someone else's press wrote, or one drafted outside the turn", async () => {
    const s = setup();
    const t = turnOf(s.db, s.rfp_id);
    await chargeTo({ owner: "neil.brooks", via: "button" }, () => draftResponse(s.db, gateway, { rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id, correlation_id: "neil" }));
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ ok: false, message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
    expect(answerOf(s.db, s.questions[0].requirement_id)).toBeDefined();
    expect(eventsOf(s.db, "response_item.drafted")[0]).toMatchObject({ actor_type: "system" });
    expect(s.db.select().from(S.response_items).where(and(eq(S.response_items.requirement_id, s.questions[0].requirement_id))).all()).toHaveLength(1);
  });
});

/**
 * The acts that write one question's next version (a draft, older words brought back, a copy
 * of the same answer, last time's answer), each verified here as `undo.test.ts`'s cases are: the
 * checks that read the version are the person's, under the turn, so Undo waits for them; once they
 * have read it, Undo puts back every row as it was. The record keeps what was spent and read: the
 * events, the model's runs, the retrieval and the jobs.
 */
const RECORD = new Set(["workflow_events", "ai_runs", "retrieval_snapshots", "jobs"]);
function rowsOf(db: Db) {
  const snap = snapshot(db);
  for (const table of RECORD) snap.delete(table);
  // The queue's own health line, kept each time it runs.
  for (const row of [...(snap.get("settings")?.keys() ?? [])]) if ((JSON.parse(row) as { key: string }).key === "background_health") snap.get("settings")!.delete(row);
  return snap;
}

/** WR Berkley's 2024 bid, won, which answered the first question in the same words. */
function lastBidOf(s: Setup) {
  const prior = s.db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP 2024", issuer_name: "WR Berkley", lifecycle_state: "won_closed", line_of_business: "TSI_CANADA", submission_deadline: "2024-10-30T22:00:00.000Z" }).returning().get().rfp_id;
  const q = s.db.insert(S.requirements).values({ rfp_id: prior, ordinal: 1, requirement_text: QUESTIONS[0], normalized_requirement: QUESTIONS[0].toLowerCase(), category: "security", kind: "question", source_label: "2.1" }).returning().get();
  s.db.insert(S.response_items).values({ rfp_id: prior, requirement_id: q.requirement_id, version: 1, response_text: "TSI has used Entrust for two-factor authentication since 2019.", status: "approved" }).run();
}

const draftBy = (s: Setup, i: number, revise?: string) =>
  draftResponse(s.db, gateway, { rfp_id: s.rfp_id, requirement_id: s.questions[i].requirement_id, correlation_id: `neil-${i}-${revise ? "revise" : "draft"}`, ...(revise ? { revise: { notes: [personNote(revise, "neil.brooks")!] } } : {}) });

const VERSIONS: Record<string, { asked_twice?: true; before?: (s: Setup) => Promise<unknown> | void; input: (s: Setup) => Record<string, unknown>; what: string }> = {
  answer_draft: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id }), what: "Drafted 1.01" },
  // A fresh draft on request, over words already there; Undo takes only the new version.
  "answer_draft over a draft": { before: (s) => draftBy(s, 0), input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id }), what: "Drafted version 2 of 1.01" },
  answer_restore_version: {
    // Neil's first words, then a revision of them.
    before: async (s) => {
      await draftBy(s, 0);
      s.db.update(S.response_items).set({ response_text: "TSI asks remote users for a second factor." }).where(eq(S.response_items.requirement_id, s.questions[0].requirement_id)).run();
      await draftBy(s, 0, "Name the product.");
    },
    input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id, version: null }),
    what: "Brought back version 1's words for 1.01",
  },
  // Answers' Restore on an earlier version: the same withdrawal as taking a revision back.
  answer_restore: {
    before: async (s) => {
      await draftBy(s, 0);
      s.db.update(S.response_items).set({ response_text: "TSI asks remote users for a second factor." }).where(eq(S.response_items.requirement_id, s.questions[0].requirement_id)).run();
      await draftBy(s, 0, "Name the product.");
    },
    input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id, version: 1 }),
    what: "Brought back version 1's words for 1.01",
  },
  answer_copy_same: { asked_twice: true, before: (s) => draftBy(s, 0), input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.questions[3].requirement_id, open: null }), what: "Copied the same answer into 1.04" },
  answer_reuse_last_time: { before: (s) => lastBidOf(s), input: (s) => ({ rfp_id: s.rfp_id }), what: "Started 1.01 from the 2024 submission" },
};

describe("Undo this turn after one question's next version", () => {
  for (const [name, c] of Object.entries(VERSIONS)) {
    it(`${name}: waits for the version's checks, then puts back every row as it was`, async () => {
      const s = setup(c.asked_twice ? { asked_twice: true } : {});
      await c.before?.(s);
      await drain(s.db);
      const t = turnOf(s.db, s.rfp_id);
      const before = rowsOf(s.db);
      const act = REGISTRY[name.split(" ")[0] as keyof typeof REGISTRY] as unknown as ActionDef;

      expect(await runAction(act, t.asAsk, c.input(s), { db: s.db, gateway })).toMatchObject({ ok: true });
      const checks = s.db.select().from(S.jobs).where(eq(S.jobs.kind, CHECKS_KIND)).all().filter((j) => j.finished_at === null);
      expect(checks).toHaveLength(1);
      expect(checks[0].payload).toMatchObject({ spend_owner: "joanna.neal", via: "ask", turn_id: t.turn_id });
      expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ ok: false, message: "Nothing was undone: a run this turn started is still going. Undo it once that finishes." });

      await drain(s.db);
      expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ ok: true, reversed: [c.what], kept: [] });
      expect(diff(before, rowsOf(s.db))).toEqual([]);
      expect(undoViews(s.db, JOANNA, [t.turn_id])).toEqual({ [t.turn_id]: { open: 0, undone: 1 } });
    });
  }

  it("leaves a fresh draft someone saved a newer version over, and the words before it", async () => {
    const s = setup();
    await draftBy(s, 0);
    const t = turnOf(s.db, s.rfp_id);
    await runAction(REGISTRY.answer_draft as unknown as ActionDef, t.asAsk, { rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id }, { db: s.db, gateway });
    await drain(s.db);
    editResponse(s.db, { response_item_id: answerOf(s.db, s.questions[0].requirement_id, 2)!.response_item_id, response_text: "Neil's words.", actor_id: "neil.brooks" });
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ ok: false, kept: [{ what: "Drafted version 2 of 1.01", why: "A newer version was saved since, so it stays." }] });
    expect(s.db.select({ v: S.response_items.version }).from(S.response_items).all().map((r) => r.v)).toEqual([1, 2, 3]);
  });

  // The card and the run hold the same answers, and neither holds the page's Redraft.
  it("draws the card exactly where the run would draft: the page's Redraft on an approved answer, never Ask", async () => {
    const s = setup();
    await draftBy(s, 0);
    await drain(s.db);
    const q = s.questions[0].requirement_id;
    s.db.update(S.response_items).set({ status: "approved" }).where(eq(S.response_items.requirement_id, q)).run();
    const act = REGISTRY.answer_draft as unknown as ActionDef;
    const input = { rfp_id: s.rfp_id, requirement_id: q };
    const held = "1.01's answer is approved, so a new draft is a person's call on the Draft page. To change its words, propose a revision.";
    const t = turnOf(s.db, s.rfp_id);
    expect(await act.preview!(input, { db: s.db, principal: t.asAsk })).toMatchObject({ ok: false, message: held });
    expect(await runAction(act, t.asAsk, input, { db: s.db, gateway })).toMatchObject({ ok: false, message: held });
    expect(await act.preview!(input, { db: s.db, principal: atButton })).toMatchObject({ says: expect.stringMatching(/^Draft version 2 of 1\.01 from the library/) });
    expect(await runAction(act, atButton, input, { db: s.db, gateway })).toMatchObject({ ok: true, message: expect.stringMatching(/^Drafted version 2\./) });
  });
});

describe("the checks a person's draft starts (D-182, hold 5)", () => {
  it("read nothing once the person's week is used up: every sentence says Not checked, and the version is never clean", async () => {
    const s = setup();
    // Each read the judge would make is refused on the person's allowance, as the gateway refuses it.
    const overWeek = { ...gateway, judge: async () => Promise.reject(new SpendCeilingError("openai", 20.4, 20, "person")) } as AiGateway;
    const t = turnOf(s.db, s.rfp_id);
    expect(await runAction(REGISTRY.answer_draft as unknown as ActionDef, t.asAsk, { rfp_id: s.rfp_id, requirement_id: s.questions[0].requirement_id }, { db: s.db, gateway: overWeek })).toMatchObject({ ok: true });
    await drain(s.db);
    const a = answerOf(s.db, s.questions[0].requirement_id)!;
    const reads = a.governance_flags.filter((f) => f.kind === "citation_check");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((f) => f.verdict === "amber" && f.detail === NOT_CHECKED)).toBe(true);
    expect(cleanAnswerIds(s.db, s.rfp_id)).not.toContain(a.response_item_id);
  });
});

describe("Stop drafting", () => {
  const STOP = REGISTRY.draft_all_stop as unknown as ActionDef;

  it("is the presser's on the record, under the run, saying how far it got", async () => {
    const s = setup();
    const t = turnOf(s.db, s.rfp_id);
    const card = await mintCard(s.db, DRAFT_ALL, t.asAsk, { rfp_id: s.rfp_id });
    await press(s.db, atPanel, { card_id: (card as { card_id: string }).card_id, decision: "accepted" }, undefined, gateway);
    // The run has set out its three and is drafting the first.
    const job = s.db.select().from(S.jobs).get()!;
    expect(job).toMatchObject({ status: "running", payload: { queued: 3 } });

    const said = "Stopping after the draft in progress. Nothing was drafted before it. 2 questions are left without a draft.";
    expect(await runAction(STOP, { ...JOANNA, via: "button", correlation_id: "stop-1" }, { rfp_id: s.rfp_id }, { db: s.db })).toEqual({ ok: true, message: said });
    const [stopped] = eventsOf(s.db, "drafting.stopped");
    expect(stopped).toMatchObject({ correlation_id: job.correlation_id, actor_type: "user", actor_id: "joanna.neal", previous_state: "running", new_state: "cancelled", related_object_type: "job", related_object_id: job.job_id, reason: said });
    expect(stopped.metadata).toMatchObject({ job_id: job.job_id, started: true, drafted: 0, left: 2, via: "button" });
    // The draft in progress lands, and the run ends there, as it said.
    await drain(s.db);
    expect(s.db.select().from(S.response_items).all()).toHaveLength(1);
    expect(await runAction(STOP, { ...JOANNA, via: "button", correlation_id: "stop-2" }, { rfp_id: s.rfp_id }, { db: s.db })).toEqual({ ok: false, message: "No drafting run is going." });
  });

  it("stops a run still waiting its turn before its first draft, and counts what a running one drafted", () => {
    const s = setup();
    const now = new Date().toISOString();
    const waiting = s.db.insert(S.jobs).values({ kind: "drafting", rfp_id: s.rfp_id, correlation_id: "d-0", status: "queued", progress: 0, payload: { spend_owner: "joanna.neal", via: "button" }, heartbeat_at: now }).returning().get();
    expect(stopDraftingAs(s.db, s.rfp_id, { actor_type: "user", actor_id: "joanna.neal" })).toMatchObject({ job_id: waiting.job_id, started: false, drafted: 0, left: 3 });
    expect(eventsOf(s.db, "drafting.stopped").find((e) => e.related_object_id === waiting.job_id)?.reason).toBe("Stopped before the first draft. 3 questions are left without a draft.");
    expect(s.db.select().from(S.jobs).where(eq(S.jobs.job_id, waiting.job_id)).get()).toMatchObject({ status: "cancelled", progress_message: "Stopped before it started.", finished_at: expect.any(String) });

    const running = s.db.insert(S.jobs).values({ kind: "drafting", rfp_id: s.rfp_id, correlation_id: "d-1", status: "running", progress: 1 / 3, payload: { spend_owner: "joanna.neal", via: "button", queued: 3 }, started_at: now, heartbeat_at: now }).returning().get();
    s.db.insert(S.workflow_events).values({ rfp_id: s.rfp_id, correlation_id: "d-1", event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse" }).run();
    expect(stopDraftingAs(s.db, s.rfp_id, { actor_type: "user", actor_id: "joanna.neal" })).toMatchObject({ job_id: running.job_id, started: true, drafted: 1, left: 1 });
    expect(eventsOf(s.db, "drafting.stopped").find((e) => e.related_object_id === running.job_id)?.reason).toBe("Stopping after the draft in progress. The 1 answer drafted so far stays. 1 question is left without a draft.");
  });
});
