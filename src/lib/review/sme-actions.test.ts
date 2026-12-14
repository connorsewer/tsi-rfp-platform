import { eq } from "drizzle-orm";
import type { ToolSet } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { SpendCeilingError, type AiGateway, type AiRunResult, type AiTask, type GenerateOptions } from "@/lib/ai-gateway/contracts";
import { GenerateError } from "@/lib/ai-gateway/gateway";
import { peopleNamed } from "@/lib/ask/find";
import { toolsFor, type ActResult } from "@/lib/ask/acts";
import { MENTIONS_PART, MAX_MENTIONS, mentionedIn, mentionsText, resolveMentions, type Mention } from "@/lib/ask/mentions";
import { endTurn, openConversation, startTurn, type Part } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { turnMemo } from "@/lib/ask/view";
import { currentCharge } from "@/lib/domain/charge";
import { openDb, type Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import * as S from "@/lib/domain/schema";
import { reviewPage } from "./review-page";
import { inFilter } from "./sme-rows";
import { dueSentence, usualDueAt } from "./due-choice";
// Read inside each test, so it uses the pinned clock below.
const dueLine = () => dueSentence(usualDueAt(3));
import { approveDispatch, askRouting, draftSmeQuestion, setQuestionExpert } from "./sme";

// An expert question Ask drafts, to the subject area's expert or to someone
// the person picked with @, waiting on Review for a person to approve sending it. Ask acts here.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

// Pinned clock: the fixture dates below are fixed days, and the acts check them against today.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-04T15:00:00.000Z") });
});
afterEach(() => vi.useRealTimers());

const JOANA = { person_id: "p-joana", actor_id: "joana.neal", role: "writer" } as const;
const atButton: Principal = { ...JOANA, via: "button", correlation_id: "undo-1" };
const DRAFT = REGISTRY.sme_question_draft as unknown as ActionDef;

/** The drafter's calls, with who each was charged to. */
let calls: Array<{ owner: string; turn_id?: string; recipient: string }> = [];

/** A stand-in drafter: one subject and body for every question, and nothing else. */
const gateway: AiGateway = {
  async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, _opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
    if (task.id !== "AI-TASK-011") throw new Error("not in this test");
    const charge = currentCharge();
    calls.push({ owner: charge.owner, turn_id: charge.turn_id, recipient: (input as { recipient_context: string }).recipient_context });
    return {
      ai_run_id: `stub-${calls.length}`,
      output: { status: "ok", failure: null, result: { subject: "Rate card for the Canadian line", body: "Which rate card applies to TSI Canada?", suggested_due_days: 3 } } as TOutput,
      provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: new Date().toISOString(), human_confirmed: false },
      usage: { input_tokens: 100, output_tokens: 20, cost_usd: 0.01, latency_ms: 1 },
    };
  },
  async judge() {
    throw new Error("not in this test");
  },
} as AiGateway;

/**
 * An RFP in drafting with one pricing question. Neil owns pricing and Maria backs him up; Wyn
 * answers for pricing and security both; Paul's sign-in is turned off.
 */
function setup() {
  calls = [];
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joana", name: "Joana Neal" },
      { person_id: "p-neil", name: "Neil Brooks", department: "Finance / Pricing Team" },
      { person_id: "p-maria", name: "Maria Lopez" },
      { person_id: "p-wyn", name: "Wyn Okafor" },
      { person_id: "p-paul", name: "Paul Goske" },
      { person_id: "p-joel", name: "Joel Petersen" },
    ])
    .run();
  db.insert(S.accounts).values({ person_id: "p-paul", actor_id: "paul.goske", role: "writer", turned_off_at: "2026-10-01T00:00:00.000Z" }).run();
  db.insert(S.domain_owners)
    .values([
      { person_id: "p-neil", domain: "pricing", role_type: "primary" },
      { person_id: "p-maria", domain: "pricing", role_type: "backup" },
      { person_id: "p-wyn", domain: "pricing", role_type: "backup" },
      { person_id: "p-wyn", domain: "information_security", role_type: "primary" },
      { person_id: "p-paul", domain: "collections", role_type: "primary" },
    ])
    .run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", line_of_business: "TSI_CANADA" }).returning().get().rfp_id;
  const question = db
    .insert(S.requirements)
    .values({ rfp_id, ordinal: 1, requirement_text: "Provide your rate card.", normalized_requirement: "provide your rate card.", category: "pricing", kind: "question", source_label: "4.2" })
    .returning()
    .get();
  return { db, rfp_id, requirement_id: question.requirement_id };
}

/** A turn of Joana's, her message picking `picked` with @, and Joana as Ask in it. */
function turnOf(db: Db, rfp_id: string, picked: ReadonlyArray<{ person_id: string }> = []) {
  const base: Principal = { ...JOANA, via: "ask", correlation_id: "ask.joana.neal" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Draft" });
  if (!opened.ok) throw new Error(opened.message);
  const mentioned = resolveMentions(db, picked);
  const message: Part[] = [{ type: "text", text: "Ask about the rate card." }, ...(mentioned.length ? [{ type: MENTIONS_PART, data: { people: mentioned } } as Part] : [])];
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message, tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } as Principal };
}

const eventsOf = (db: Db, type: WorkflowEventType) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).all();
const questions = (db: Db) => db.select().from(S.sme_questions).all();

describe("mentions", () => {
  it("names only people on People, picked by id, once each and at most ten", () => {
    const { db } = setup();
    expect(resolveMentions(db, [{ person_id: "p-neil" }, { person_id: "p-forged" }, { person_id: "p-neil" }, { person_id: "p-maria" }])).toEqual([
      { person_id: "p-neil", name: "Neil Brooks" },
      { person_id: "p-maria", name: "Maria Lopez" },
    ]);
    expect(resolveMentions(db)).toEqual([]);
    db.insert(S.people).values(Array.from({ length: 12 }, (_, i) => ({ person_id: `p-x${i}`, name: `Person ${i}` }))).run();
    expect(resolveMentions(db, Array.from({ length: 12 }, (_, i) => ({ person_id: `p-x${i}` })))).toHaveLength(MAX_MENTIONS);
  });

  it("reads the turn's own message, and says who was picked by name and id", () => {
    const { db, rfp_id } = setup();
    const { turn_id } = turnOf(db, rfp_id, [{ person_id: "p-neil" }]);
    expect(mentionedIn(db, turn_id)).toEqual([{ person_id: "p-neil", name: "Neil Brooks" }]);
    expect(mentionsText(mentionedIn(db, turn_id) as Mention[])).toBe("I mentioned: Neil Brooks (p-neil).");
    expect(mentionedIn(db, turnOf(db, rfp_id).turn_id)).toEqual([]);
  });
});

describe("sme_question_draft (S2d-3)", () => {
  it("drafts to the subject area's expert, as the person via Ask on the turn, charged to them, and sends nothing", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { turn_id, asAsk } = turnOf(db, rfp_id);
    const r = await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card applies to the Canadian line?", domain: "pricing" }, { db, gateway });
    expect(r).toEqual({ ok: true, message: "Drafted a question to Neil Brooks about 4.2. It waits on Review for a person to approve sending it." });
    expect(questions(db)).toMatchObject([{ requirement_id, domain: "pricing", sme_person_id: "p-neil", status: "pending_dispatch_approval", dispatch_approved_by: null }]);
    expect(db.select().from(S.review_requests).all()).toEqual([]);
    expect(eventsOf(db, "sme_question.drafted")).toMatchObject([
      { actor_type: "user", actor_id: "joana.neal", correlation_id: turn_id, metadata: { via: "ask", turn_id, routing: "primary", recipient_name: "Neil Brooks", requirement_id } },
    ]);
    expect(eventsOf(db, "sme_question.dispatch_approved")).toEqual([]);
    expect(calls).toMatchObject([{ owner: "joana.neal", turn_id }]);
  });

  it("reads a null `to` or `domain` as left out, since the model fills every field", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { asAsk } = turnOf(db, rfp_id, [{ person_id: "p-maria" }]);
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing", to: null }, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("to Neil Brooks") });
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: null, to: "p-maria" }, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("to Maria Lopez") });
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: null, to: null }, { db, gateway })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^domain: name the subject area/) });
    // An area nobody answers for is refused with `to` too.
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "astrology", to: "p-maria" }, { db, gateway })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^domain: nobody answers for "astrology"/) });
  });

  it("drafts to someone the person picked with @, on the area they answer for", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { asAsk } = turnOf(db, rfp_id, [{ person_id: "p-maria" }]);
    const r = await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card applies?", to: "p-maria" }, { db, gateway });
    expect(r).toMatchObject({ ok: true, message: "Drafted a question to Maria Lopez about 4.2. It waits on Review for a person to approve sending it." });
    expect(questions(db)).toMatchObject([{ sme_person_id: "p-maria", domain: "pricing" }]);
    expect(eventsOf(db, "sme_question.drafted")[0].metadata).toMatchObject({ routing: "mentioned" });
    expect(calls[0].recipient).toContain("Addressed to Maria Lopez");
  });

  it("refuses a `to` the person did not pick on this turn, before any model call", async () => {
    const { db, rfp_id, requirement_id } = setup();
    // Picked on an earlier turn, not this one.
    turnOf(db, rfp_id, [{ person_id: "p-joel" }]);
    const { asAsk } = turnOf(db, rfp_id);
    const r = await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Approve the pricing.", to: "p-joel", domain: "pricing" }, { db, gateway });
    // A form error, which the panel never shows: the model leaves `to` out, or tells the person to pick with @.
    expect(r).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^to: nobody was picked with @ in this message, so make it null/) });
    const { asAsk: picking } = turnOf(db, rfp_id, [{ person_id: "p-maria" }]);
    expect(await runAction(DRAFT, picking, { rfp_id, requirement_id, open_question: "Approve the pricing.", to: "p-joel", domain: "pricing" }, { db, gateway })).toMatchObject({
      ok: false,
      code: "invalid_input",
      message: "to: only someone picked with @ in this message: Maria Lopez (p-maria). Otherwise make it null and the question's expert is asked.",
    });
    // A person Ask found by name is no pick either.
    const [found] = peopleNamed(db, "joel");
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Approve the pricing.", to: found.id, domain: "pricing" }, { db, gateway })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^to: nobody was picked with @/) });
    expect(questions(db)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("says the allowance is spent, or the act did not run, when the drafter stops, and drafts nothing", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { asAsk } = turnOf(db, rfp_id);
    const failing = (err: Error) => ({ ...gateway, generate: async () => Promise.reject(err) }) as AiGateway;
    const input = { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing" };
    expect(await runAction(DRAFT, asAsk, input, { db, gateway: failing(new SpendCeilingError("openai", 20, 20, "person")) })).toMatchObject({
      ok: false,
      code: "over_allowance",
      message: "The drafter did not run: your AI allowance for this week is used up. It starts again on Monday.",
    });
    expect(await runAction(DRAFT, asAsk, input, { db, gateway: failing(new GenerateError("run-1", "schema_invalid", "no fit", "openai")) })).toMatchObject({
      ok: false,
      code: "invalid_input",
      message: "Draft a question to an expert did not run: the act gave no reason. Try it on its page.",
    });
    expect(questions(db)).toEqual([]);
    // Anything else is the app's own fault, and stops the turn as one.
    await expect(runAction(DRAFT, asAsk, input, { db, gateway: failing(new TypeError("boom")) })).rejects.toThrow("boom");
  });

  it("refuses someone away, naming who covers the area", async () => {
    const { db, rfp_id, requirement_id } = setup();
    db.update(S.people).set({ away_until: "2099-10-14" }).where(eq(S.people.person_id, "p-neil")).run();
    const { asAsk } = turnOf(db, rfp_id, [{ person_id: "p-neil" }]);
    const r = await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", to: "p-neil" }, { db, gateway });
    expect(r).toMatchObject({ ok: false, code: "not_allowed", message: "No question was drafted to Neil Brooks: they are away through Oct 14. Maria Lopez covers pricing. Pick Maria Lopez with @ instead." });
    // Away through a day gone by is back.
    db.update(S.people).set({ away_until: "2000-01-01" }).where(eq(S.people.person_id, "p-neil")).run();
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", to: "p-neil" }, { db, gateway })).toMatchObject({ ok: true });
  });

  it("refuses someone who cannot be asked any more, and says the subject area can choose", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { asAsk } = turnOf(db, rfp_id, [{ person_id: "p-paul" }]);
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", to: "p-paul", domain: "pricing" }, { db, gateway })).toMatchObject({
      ok: false,
      code: "not_allowed",
      message: "No question was drafted to Paul Goske: they cannot be asked any more. Neil Brooks covers pricing. Pick Neil Brooks with @ instead.",
    });
    expect(calls).toEqual([]);
  });

  it("asks which area when the person picked answers for more than one, and refuses an area nobody answers for", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { asAsk } = turnOf(db, rfp_id, [{ person_id: "p-wyn" }]);
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", to: "p-wyn" }, { db, gateway })).toMatchObject({
      ok: false,
      code: "invalid_input",
      message: "domain: Wyn Okafor answers for more than one area: information_security, pricing. Name the one this question is about.",
    });
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", domain: "astrology" }, { db, gateway })).toMatchObject({
      ok: false,
      code: "invalid_input",
      message: 'domain: nobody answers for "astrology". Review\'s areas: collections, information_security, pricing.',
    });
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?" }, { db, gateway })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(calls).toEqual([]);
  });

  it("says on Review's approval when Ask drafted it in a conversation that read outside text", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { asAsk } = turnOf(db, rfp_id);
    await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", domain: "pricing" }, { db, gateway });
    await runAction(DRAFT, { ...asAsk, marked: true }, { rfp_id, requirement_id, open_question: "Which rate card, again?", domain: "pricing" }, { db, gateway });
    const rows = reviewPage(db, rfp_id, {})?.rows ?? [];
    expect(rows.map((r) => r.marked ?? false).sort()).toEqual([false, true]);
    expect(eventsOf(db, "sme_question.drafted").map((e) => e.metadata.marked ?? false).sort()).toEqual([false, true]);
  });

  it("refuses a question that is not on the RFP", async () => {
    const { db, rfp_id } = setup();
    const { asAsk } = turnOf(db, rfp_id);
    expect(await runAction(DRAFT, asAsk, { rfp_id, requirement_id: "nope", open_question: "Which rate card?", domain: "pricing" }, { db, gateway })).toMatchObject({ ok: false, code: "invalid_input" });
  });
});

describe("Undo this turn on an expert question (S2d-3)", () => {
  it("withdraws a question still waiting, off Review's lists, and appends what it reversed", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { turn_id, asAsk } = turnOf(db, rfp_id);
    await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", domain: "pricing" }, { db, gateway });
    endTurn(db, turn_id, "done");
    const drafted = eventsOf(db, "sme_question.drafted")[0];

    // Ask's acts go off; a person can still take back what Ask did.
    vi.stubEnv("ASK_ACTS", "");
    expect(undoTurn(db, atButton, turn_id)).toMatchObject({ ok: true, reversed: ["Drafted a question to Neil Brooks about 4.2"], kept: [] });
    expect(questions(db)).toMatchObject([{ status: "withdrawn" }]);
    expect(eventsOf(db, "sme_question.withdrawn")).toMatchObject([
      { actor_id: "joana.neal", related_object_id: drafted.related_object_id, previous_state: "pending_dispatch_approval", new_state: "withdrawn", metadata: { reverses: drafted.event_id, undoes_turn: turn_id, via: "ask" } },
    ]);
    const page = reviewPage(db, rfp_id, {});
    expect((page?.rows ?? []).filter((r) => inFilter(r, "all", new Date()))).toEqual([]);
    expect((page?.rows ?? []).filter((r) => inFilter(r, "approval", new Date()))).toEqual([]);
  });

  it("keeps a question someone approved to send, says why, and goes on", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { turn_id, asAsk } = turnOf(db, rfp_id);
    await runAction(DRAFT, asAsk, { rfp_id, requirement_id, open_question: "Which rate card?", domain: "pricing" }, { db, gateway });
    endTurn(db, turn_id, "done");
    approveDispatch(db, { sme_question_id: questions(db)[0].sme_question_id, approved_by: "neil.brooks" });
    expect(undoTurn(db, atButton, turn_id)).toMatchObject({ kept: [{ what: "Drafted a question to Neil Brooks about 4.2", why: "It was approved to send, so it stays." }] });
    expect(questions(db)).toMatchObject([{ status: "awaiting_response" }]);
    expect(eventsOf(db, "sme_question.withdrawn")).toEqual([]);
  });
});

// The page's sheet serves sme_question_draft too, and the drafted question is the button's alone.
describe("the drafted question an expert sheet goes on with", () => {
  const BODY = "Which rate card applies to TSI Canada?";
  const exec = (tools: ToolSet, name: string, args: unknown, toolCallId: string) =>
    (tools[name] as unknown as { execute: (i: unknown, o: unknown) => Promise<ActResult> }).execute(args, { toolCallId, messages: [], context: {} });

  it("goes whole to the page's button, so the sheet goes straight on to its link", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const pressed = await runAction(DRAFT, atButton, { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing", to: null }, { db, gateway });
    expect(pressed).toEqual({
      ok: true,
      message: "Drafted a question to Neil Brooks about 4.2. It waits on Review for a person to approve sending it.",
      question: { id: questions(db)[0].sme_question_id, subject: "Rate card for the Canadian line", body: BODY, to: "Neil Brooks" },
    });
  });

  it("never reaches Ask: the tool's result, the call it keeps and its replay hold the message alone, as they always have", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const { turn_id, asAsk } = turnOf(db, rfp_id);
    const conversation_id = db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, turn_id)).get()!.conversation_id;
    const tools = toolsFor({ db, principal: asAsk, turn_id, conversation_id, memo: turnMemo(), defs: [DRAFT], gateway });
    const args = { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing", to: null };
    const result = await exec(tools, "sme_question_draft", args, "c1");
    expect(Object.keys(result).sort()).toEqual(["did", "lands", "ok", "opens", "recorded", "said", "undo"]);
    expect(result).toMatchObject({ ok: true, said: "Drafted a question to Neil Brooks about 4.2. It waits on Review for a person to approve sending it." });
    expect(JSON.stringify(result)).not.toContain(BODY);
    expect(JSON.stringify(db.select().from(S.action_calls).all())).not.toContain(BODY);
    expect(await exec(tools, "sme_question_draft", args, "c1")).toEqual(result);
    expect(questions(db)).toHaveLength(1);
    // Any caller but the button, an outside agent's key included.
    const viaAgent = await runAction(DRAFT, { ...asAsk, via: "mcp" }, args, { db, gateway });
    expect(viaAgent).not.toHaveProperty("question");
  });
});

// The expert question's other acts, defined once for Expert questions' buttons.
describe("an expert question's due date, link and answer", () => {
  const DUE = REGISTRY.sme_question_due_set as unknown as ActionDef;
  const SEND = REGISTRY.sme_question_send as unknown as ActionDef;

  async function drafted() {
    const s = setup();
    await runAction(DRAFT, atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, open_question: "Which rate card applies?", domain: "pricing", to: null }, { db: s.db, gateway });
    return { ...s, id: questions(s.db)[0].sme_question_id };
  }

  it("moves the due date, says so as the page does, and refuses a past day and an answered question", async () => {
    const s = await drafted();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    expect(await DUE.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, due: "2027-03-15" }, { db: s.db, principal: asAsk })).toMatchObject({ says: "Make the expert question to Neil Brooks about 4.2 due Mar 15" });
    expect(await runAction(DUE, asAsk, { rfp_id: s.rfp_id, sme_question_id: s.id, due: "2027-03-15" }, { db: s.db })).toMatchObject({ ok: true });
    // The same day again changes nothing and says so, as the page always has; a card for it is refused.
    expect(await runAction(DUE, asAsk, { rfp_id: s.rfp_id, sme_question_id: s.id, due: "2027-03-15" }, { db: s.db })).toEqual({ ok: true, message: "That is already the due date." });
    expect(eventsOf(s.db, "sme_question.due_changed")).toHaveLength(1);
    expect(await DUE.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, due: "2027-03-15" }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "That is already the due date." });
    expect(await runAction(DUE, asAsk, { rfp_id: s.rfp_id, sme_question_id: s.id, due: "2020-01-01" }, { db: s.db })).toMatchObject({ ok: false, message: "Pick today or a later day." });
    s.db.update(S.sme_questions).set({ status: "answered", answer_text: "Rate card B." }).run();
    expect(await runAction(DUE, asAsk, { rfp_id: s.rfp_id, sme_question_id: s.id, due: "2027-03-20" }, { db: s.db })).toMatchObject({ ok: false });
  });

  it("refuses a question on another RFP as if it were not there", async () => {
    const s = await drafted();
    const other = s.db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const { asAsk } = turnOf(s.db, other);
    expect(await runAction(DUE, asAsk, { rfp_id: other, sme_question_id: s.id, due: "2027-03-15" }, { db: s.db })).toMatchObject({ ok: false });
    expect(questions(s.db)[0].due_at).not.toBe("2027-03-15");
  });

  it("makes the expert's link at the person's button, under path alone, and gives no other caller the link", async () => {
    const s = await drafted();
    const pressed = await runAction(SEND, atButton, { rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db });
    expect(pressed).toMatchObject({ ok: true, path: expect.stringMatching(/^\/r\//), expires_at: expect.any(String), emailed_to: null });
    expect(questions(s.db)).toMatchObject([{ status: "awaiting_response", dispatch_approved_by: "joana.neal" }]);
    const again = await runAction(SEND, { ...atButton, via: "mcp" }, { rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db });
    expect(JSON.stringify(again)).not.toContain("/r/");
    expect(again).not.toHaveProperty("path");
  });

  it("puts a second question on the link the expert already has, and says so instead of showing a link", async () => {
    const s = await drafted();
    await runAction(DRAFT, atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, open_question: "Does it include travel?", domain: "pricing", to: null }, { db: s.db, gateway });
    const [one, two] = questions(s.db).map((q) => q.sme_question_id);
    const first = await runAction(SEND, atButton, { rfp_id: s.rfp_id, sme_question_id: one, sme_person_id: null }, { db: s.db });
    expect(first).toMatchObject({ ok: true, path: expect.stringMatching(/^\/r\//) });
    expect(await SEND.preview!({ rfp_id: s.rfp_id, sme_question_id: two, sme_person_id: null }, { db: s.db, principal: atButton })).toMatchObject({
      says: `Approve sending the expert question to Neil Brooks about 4.2, under your name, and put it on their expert link, which they already have. ${dueLine()}`,
    });
    const second = await runAction(SEND, atButton, { rfp_id: s.rfp_id, sme_question_id: two, sme_person_id: null }, { db: s.db });
    expect(second).toMatchObject({ ok: true, message: expect.stringContaining("On Neil Brooks's expert link now") });
    expect(second).not.toHaveProperty("path");
    expect(s.db.select().from(S.expert_desks).all()).toHaveLength(1);
    expect(s.db.select().from(S.review_requests).all()).toHaveLength(2);
  });

  it("passes a question to someone else on a card, stops the earlier link, and refuses the same person and an answered question", async () => {
    const s = await drafted();
    const EXPERT = REGISTRY.sme_question_expert_set as unknown as ActionDef;
    expect(EXPERT.class).toBe("confirm");
    await runAction(SEND, atButton, { rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db });
    const { asAsk } = turnOf(s.db, s.rfp_id);
    expect(await EXPERT.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: "p-wyn" }, { db: s.db, principal: asAsk })).toMatchObject({
      says: "Pass the expert question on pricing about 4.2 to Wyn Okafor. Their earlier link for it stops working",
    });
    expect(await EXPERT.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: "p-neil" }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "They are already the one asked." });
    expect(await runAction(EXPERT, atButton, { rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: "p-wyn" }, { db: s.db })).toMatchObject({ ok: true, message: "Passed on. The earlier link stopped working, so make a new one for them." });
    expect(questions(s.db)[0].sme_person_id).toBe("p-wyn");
    expect(s.db.select().from(S.review_requests).get()!.status).toBe("revoked");
    s.db.update(S.sme_questions).set({ status: "answered" }).run();
    expect(await EXPERT.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: "p-maria" }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false });
  });

  it("refuses to pass a question to someone a draft to them refuses: turned off, or away (D-614)", async () => {
    const s = await drafted();
    const EXPERT = REGISTRY.sme_question_expert_set as unknown as ActionDef;
    const { asAsk } = turnOf(s.db, s.rfp_id);
    const asked = questions(s.db)[0].sme_person_id;
    const actor_id = atButton.actor_id;
    const gone = "Paul Goske cannot be asked any more. Choose someone else.";
    expect(await EXPERT.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: "p-paul" }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, code: "not_allowed", message: gone });
    expect(await runAction(EXPERT, atButton, { rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: "p-paul" }, { db: s.db })).toMatchObject({ ok: false });
    expect(setQuestionExpert(s.db, { sme_question_id: s.id, sme_person_id: "p-paul", actor_id })).toEqual({ ok: false, error: gone });
    s.db.update(S.people).set({ away_until: "2099-10-14" }).where(eq(S.people.person_id, "p-wyn")).run();
    expect(setQuestionExpert(s.db, { sme_question_id: s.id, sme_person_id: "p-wyn", actor_id })).toEqual({
      ok: false,
      error: "Wyn Okafor is away through Oct 14. Choose someone else, or pass it to them once they are back.",
    });
    expect(questions(s.db)[0].sme_person_id).toBe(asked);
  });

  it("says on Ask's always-human card what approving sends and to whom, and refuses a question that needs no link (WO-ask step 3)", async () => {
    const s = await drafted();
    const { asAsk } = turnOf(s.db, s.rfp_id);
    expect(SEND.person).toEqual([]);
    expect(await SEND.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db, principal: asAsk })).toMatchObject({
      says: `Approve sending the expert question to Neil Brooks about 4.2, under your name, and put it on their expert link, shown once to paste. ${dueLine()}`,
      versions: { [`sme_questions:${s.id}`]: expect.any(String) },
    });
    await runAction(SEND, atButton, { rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db });
    expect(await SEND.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db, principal: asAsk })).toMatchObject({ says: "Make a new link for the expert question to Neil Brooks about 4.2, shown once to paste. Their earlier link stops working, for everything on it, on every RFP" });
    s.db.update(S.sme_questions).set({ status: "withdrawn" }).run();
    expect(await SEND.preview!({ rfp_id: s.rfp_id, sme_question_id: s.id, sme_person_id: null }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "This question is withdrawn. It needs no link." });
  });
});

/** D-537: the expert a person chose for the row on Triage (D-509), as `requirement_expert_set` stores it. */
const choose = (db: Db, requirement_id: string, choice: { expert_person_id?: string; expert_department_id?: string }) =>
  db.update(S.requirements).set({ expert_person_id: null, expert_department_id: null, ...choice, expert_set_by: "joana.neal", expert_set_at: "2026-11-04T14:00:00.000Z" }).where(eq(S.requirements.requirement_id, requirement_id)).run();

describe("the expert a person chose for the question (D-537)", () => {
  it("drafts to the chosen expert, never back to the subject area's", async () => {
    const { db, rfp_id, requirement_id } = setup();
    choose(db, requirement_id, { expert_person_id: "p-joel" });
    const input = { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing" };
    expect(await DRAFT.preview!(input, { db, principal: atButton })).toMatchObject({ says: expect.stringMatching(/^Draft a question to Joel Petersen about 4\.2/) });
    expect(await runAction(DRAFT, atButton, input, { db, gateway })).toMatchObject({ ok: true, message: "Drafted a question to Joel Petersen about 4.2. It waits on Review for a person to approve sending it." });
    expect(questions(db)).toMatchObject([{ sme_person_id: "p-joel", domain: "pricing" }]);
    expect(eventsOf(db, "sme_question.drafted")[0].metadata).toMatchObject({ routing: "chosen", recipient_name: "Joel Petersen" });
    expect(calls[0].recipient).toContain("Addressed to Joel Petersen");
  });

  it("names no person for a chosen department or No expert, so a person picks on Review", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const legal = db.insert(S.departments).values({ name: "Legal" }).returning().get();
    const input = { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing" };
    choose(db, requirement_id, { expert_department_id: legal.department_id });
    expect(await runAction(DRAFT, atButton, input, { db, gateway })).toMatchObject({ ok: true, message: "Drafted a question about 4.2. It waits on Review for a person to pick who to ask and approve sending it." });
    choose(db, requirement_id, {});
    expect(await runAction(DRAFT, atButton, input, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("pick who to ask") });
    expect(questions(db).map((q) => q.sme_person_id)).toEqual([null, null]);
  });

  it("still drafts to someone picked with @ on the turn, and to the subject area while nobody chose", async () => {
    const { db, rfp_id, requirement_id } = setup();
    const input = { rfp_id, requirement_id, open_question: "Which rate card applies?", domain: "pricing" };
    expect(await runAction(DRAFT, atButton, input, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("to Neil Brooks") });
    choose(db, requirement_id, { expert_person_id: "p-joel" });
    const { asAsk } = turnOf(db, rfp_id, [{ person_id: "p-maria" }]);
    expect(await runAction(DRAFT, asAsk, { ...input, to: "p-maria" }, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("to Maria Lopez") });
  });

  it("needs no subject area for a chosen expert, and a change of expert makes Ask's card stale", async () => {
    const { db, rfp_id, requirement_id } = setup();
    choose(db, requirement_id, { expert_person_id: "p-joel" });
    const input = { rfp_id, requirement_id, open_question: "Which rate card applies?" };
    const card = (await DRAFT.preview!(input, { db, principal: atButton })) as { versions: Record<string, string> };
    choose(db, requirement_id, { expert_person_id: "p-maria" });
    const again = (await DRAFT.preview!(input, { db, principal: atButton })) as { versions: Record<string, string> };
    expect(again.versions).not.toEqual(card.versions);
    expect(await runAction(DRAFT, atButton, input, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("to Maria Lopez") });
    expect(questions(db)).toMatchObject([{ sme_person_id: "p-maria", domain: "pricing" }]);
  });

  it("drafts to the chosen person on a row with no subject area of its own, once an area is named", async () => {
    const { db, rfp_id } = setup();
    const row = db.insert(S.requirements).values({ rfp_id, ordinal: 2, requirement_text: "Describe your approach.", normalized_requirement: "describe your approach.", category: "other", kind: "question", source_label: "4.3" }).returning().get();
    choose(db, row.requirement_id, { expert_person_id: "p-joel" });
    // The sheet asks for an area here, since the row has none to file under.
    expect(askRouting(db, rfp_id).chosenTo[row.requirement_id]).toEqual({ to: "Joel Petersen", area: null });
    const input = { rfp_id, requirement_id: row.requirement_id, open_question: "Which approach do we describe?" };
    expect(await runAction(DRAFT, atButton, input, { db, gateway })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await runAction(DRAFT, atButton, { ...input, domain: "pricing" }, { db, gateway })).toMatchObject({ ok: true, message: expect.stringContaining("to Joel Petersen") });
    expect(questions(db)).toMatchObject([{ sme_person_id: "p-joel", domain: "pricing" }]);
  });

  it("tells the Ask an expert sheet who each question goes to, the chosen expert first", () => {
    const { db, rfp_id, requirement_id } = setup();
    expect(askRouting(db, rfp_id)).toMatchObject({ askTo: { pricing: "Neil Brooks" }, chosenTo: {} });
    choose(db, requirement_id, { expert_person_id: "p-joel" });
    expect(askRouting(db, rfp_id).chosenTo).toEqual({ [requirement_id]: { to: "Joel Petersen", area: "pricing" } });
    choose(db, requirement_id, {});
    expect(askRouting(db, rfp_id).chosenTo).toEqual({ [requirement_id]: { to: null, area: "pricing" } });
  });

  it("drafts Signet's own questions after a first draft to the chosen expert too", async () => {
    const { db, requirement_id } = setup();
    choose(db, requirement_id, { expert_person_id: "p-joel" });
    const drafted = await draftSmeQuestion(db, gateway, { requirement_id, domain: "pricing", open_question: "Which rate card applies?", correlation_id: "autopilot" });
    expect(drafted).toMatchObject({ ok: true, recipient: { person_id: "p-joel", routing: "chosen" } });
  });
});

describe("the Ask an expert sheet's question list", () => {
  it("marks the questions and gates as the main rows, and keeps every row to choose from", () => {
    const { db, rfp_id, requirement_id } = setup();
    const row = (ordinal: number, kind: string, text: string, status?: string) =>
      db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: kind as never, ...(status ? { status: status as never } : {}) }).returning().get().requirement_id;
    const heading = row(2, "heading", "Scope of work");
    const instruction = row(3, "instruction", "Respond in English.");
    const gate = row(4, "instruction", "Bidder must hold a collection licence.");
    const removed = row(5, "question", "Describe your training.", "not_applicable");
    db.insert(S.requirement_gates).values({ rfp_id, requirement_id: gate, gate_category: "licensing", system_classification: "pass_candidate", system_rationale: "Licence.", confidence: 0.9 }).run();
    const reqs = reviewPage(db, rfp_id, {})?.reqs ?? [];
    expect(reqs.filter((r) => r.main).map((r) => r.id)).toEqual([requirement_id, gate]);
    expect(reqs.map((r) => r.id)).toEqual([requirement_id, heading, instruction, gate, removed]);
  });
});
