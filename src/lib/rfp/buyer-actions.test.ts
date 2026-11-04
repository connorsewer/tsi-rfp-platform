import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { recordEvent } from "@/lib/domain/events";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { READ_EVENT } from "./addendum-answers";
import { SUGGEST_KIND } from "./buyer-suggestions";

// The RFP › Q&A, defined once for its buttons and for Ask. Ask acts here.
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

const JOANNA = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer" } as const;
const atButton: Principal = { ...JOANNA, via: "button", correlation_id: "b-1" };
const asAsk: Principal = { ...JOANNA, via: "ask", correlation_id: "turn-7", turn_id: "turn-7" };
const act = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

/** A gateway the suggestions never reach in these tests: the job is only queued. */
const gateway = {
  generate: async () => {
    throw new Error("not in this test");
  },
} as unknown as AiGateway;

/** WR Berkley's RFP, taking questions until January, with 4.2 on it. */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-joanna", name: "Joanna Neal" }).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", questions_deadline: "2027-01-15T22:00:00.000Z" }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Name three references.", normalized_requirement: "name three references.", category: "other", kind: "question", source_label: "4.2" }).returning().get();
  return { db, rfp_id, requirement_id: q.requirement_id };
}

type Setup = ReturnType<typeof setup>;

function suggested(s: Setup, key = "s1") {
  return recordEvent(s.db, {
    correlation_id: `suggest-${key}`,
    rfp_id: s.rfp_id,
    event_type: "buyer_question.suggested",
    actor_type: "system",
    actor_id: "rfp.suggestBuyerQuestions",
    related_object_type: "rfp_opportunity",
    related_object_id: s.rfp_id,
    metadata: { suggestions: [{ key, question: "Must the references be carriers?", requirement_id: s.requirement_id, label: "4.2", why: "4.2 does not say." }] },
  });
}

const jobs = (s: Setup) => s.db.select().from(S.jobs).where(eq(S.jobs.kind, SUGGEST_KIND)).all();

describe("suggesting questions for the buyer", () => {
  it("is charged to whoever starts it, from the page's button or from Ask, and the card says so", async () => {
    const s = setup();
    const suggest = act("buyer_questions_suggest");
    expect(await suggest.preview!({ rfp_id: s.rfp_id }, { db: s.db, principal: asAsk })).toMatchObject({ says: "Suggest questions for the buyer from what the RFP leaves unclear, charged to you" });
    expect(suggest.lasting).toBe("A model reads the RFP, charged to you, and its suggestions replace the open ones.");

    expect(await runAction(suggest, atButton, { rfp_id: s.rfp_id }, { db: s.db, gateway })).toEqual({ ok: true, message: "Suggesting questions for the buyer." });
    expect(jobs(s).map((j) => j.payload)).toEqual([{ spend_owner: "joanna.neal", via: "button" }]);
    s.db.update(S.jobs).set({ status: "succeeded", finished_at: new Date().toISOString() }).run();

    expect(await runAction(suggest, asAsk, { rfp_id: s.rfp_id }, { db: s.db, gateway })).toMatchObject({ ok: true });
    expect(jobs(s).map((j) => j.payload)).toContainEqual({ spend_owner: "joanna.neal", via: "ask", turn_id: "turn-7" });
  });

  it("refuses while a run is going, and moves its card on once a newer list comes", async () => {
    const s = setup();
    const suggest = act("buyer_questions_suggest");
    suggested(s);
    const before = await suggest.preview!({ rfp_id: s.rfp_id }, { db: s.db, principal: asAsk });
    suggested(s, "s2");
    const after = await suggest.preview!({ rfp_id: s.rfp_id }, { db: s.db, principal: asAsk });
    expect((after as { versions: unknown }).versions).not.toEqual((before as { versions: unknown }).versions);
    await runAction(suggest, atButton, { rfp_id: s.rfp_id }, { db: s.db, gateway });
    expect(await suggest.preview!({ rfp_id: s.rfp_id }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "Already suggesting questions." });
  });
});

describe("Q&A's acts", () => {
  it("add a question for the buyer as a draft, under the person's name, about the RFP question it names", async () => {
    const s = setup();
    expect(await runAction(act("buyer_question_add"), asAsk, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, question: "  May references be from 2024?  " }, { db: s.db })).toMatchObject({ ok: true });
    expect(s.db.select().from(S.buyer_questions).all()).toMatchObject([{ requirement_id: s.requirement_id, question_text: "May references be from 2024?", status: "draft", asked_by: "joanna.neal" }]);
    expect(await act("buyer_question_add").preview!({ rfp_id: s.rfp_id, requirement_id: "elsewhere", question: "x?" }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "That question is not on this RFP." });
  });

  it("keep the whole earlier wording and both times on an edit, so Undo puts the row back exactly", async () => {
    const s = setup();
    await runAction(act("buyer_question_add"), atButton, { rfp_id: s.rfp_id, requirement_id: null, question: "May references be from 2024?" }, { db: s.db });
    const q = s.db.select().from(S.buyer_questions).get()!;
    await runAction(act("buyer_question_edit"), asAsk, { rfp_id: s.rfp_id, buyer_question_id: q.buyer_question_id, question: "May the references be from 2024 or 2025?" }, { db: s.db });
    const edited = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "buyer_question.edited")).get()!;
    expect(edited.metadata).toMatchObject({ before_text: "May references be from 2024?", text_sha256: expect.stringMatching(/^[0-9a-f]{64}$/), updated_at_before: q.updated_at });
  });

  it("refuse on a card what would change nothing, with the page's own sentence", async () => {
    const s = setup();
    await runAction(act("buyer_question_add"), atButton, { rfp_id: s.rfp_id, requirement_id: null, question: "May references be from 2024?" }, { db: s.db });
    const id = s.db.select().from(S.buyer_questions).get()!.buyer_question_id;
    const ctx = { db: s.db, principal: asAsk };
    expect(await act("buyer_question_edit").preview!({ rfp_id: s.rfp_id, buyer_question_id: id, question: "May references be from 2024?" }, ctx)).toMatchObject({ ok: false, message: "Those are already its words." });
    s.db.update(S.buyer_questions).set({ status: "sent" }).run();
    expect(await act("buyer_question_edit").preview!({ rfp_id: s.rfp_id, buyer_question_id: id, question: "New words?" }, ctx)).toMatchObject({ ok: false, message: "It was already sent, so the wording stays as sent." });
    s.db.update(S.buyer_questions).set({ status: "answered" }).run();
    expect(await act("buyer_question_drop").preview!({ rfp_id: s.rfp_id, buyer_question_id: id }, ctx)).toMatchObject({ ok: false, message: "The buyer already answered it." });
    expect(await act("buyer_suggestion_keep").preview!({ rfp_id: s.rfp_id, key: "s9", question: null }, ctx)).toMatchObject({ ok: false, message: expect.stringMatching(/^That suggestion was already added or dropped/) });
    expect(await act("addendum_answer_drop").preview!({ rfp_id: s.rfp_id, key: "a9" }, ctx)).toMatchObject({ ok: false, message: expect.stringMatching(/^That answer was already recorded or dropped/) });
  });

  it("list each draft on Ask's always-human card for the person to uncheck, and refuse one already sent (WO-ask step 3)", async () => {
    const s = setup();
    for (const question of ["May references be from 2024?", "Is pricing fixed?"]) await runAction(act("buyer_question_add"), atButton, { rfp_id: s.rfp_id, requirement_id: null, question }, { db: s.db });
    const [a, b] = s.db.select().from(S.buyer_questions).all();
    const ctx = { db: s.db, principal: asAsk };
    const sent = act("buyer_questions_mark_sent");
    expect(sent.items).toBe("buyer_question_ids");
    expect(await sent.preview!({ rfp_id: s.rfp_id, buyer_question_ids: [a.buyer_question_id, b.buyer_question_id] }, ctx)).toMatchObject({
      says: "Record that 2 questions for the buyer went to the buyer outside the app, under your name",
      shows: { items: [{ id: a.buyer_question_id, label: "May references be from 2024?" }, { id: b.buyer_question_id, label: "Is pricing fixed?" }] },
    });
    s.db.update(S.buyer_questions).set({ status: "sent" }).run();
    expect(await sent.preview!({ rfp_id: s.rfp_id, buyer_question_ids: [a.buyer_question_id] }, ctx)).toMatchObject({ ok: false, message: "Those were already sent. Read Q&A again to see where they stand." });
    expect(await sent.preview!({ rfp_id: s.rfp_id, buyer_question_ids: [] }, ctx)).toMatchObject({ ok: false, message: "Choose the questions you sent." });
  });

  it("refuse a question on another RFP as if it were not there", async () => {
    const s = setup();
    await runAction(act("buyer_question_add"), atButton, { rfp_id: s.rfp_id, requirement_id: null, question: "May references be from 2024?" }, { db: s.db });
    const id = s.db.select().from(S.buyer_questions).get()!.buyer_question_id;
    const other = s.db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other", lifecycle_state: "drafting" }).returning().get().rfp_id;
    expect(await act("buyer_question_drop").preview!({ rfp_id: other, buyer_question_id: id }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "That question is gone. Read Q&A again." });
    expect(await runAction(act("buyer_question_drop"), asAsk, { rfp_id: other, buyer_question_id: id }, { db: s.db })).toMatchObject({ ok: false });
    expect(s.db.select().from(S.buyer_questions).get()!.status).toBe("draft");
  });

  it("quote a suggestion, and an addendum's answer, as the buyer's file on a card", async () => {
    const s = setup();
    suggested(s);
    recordEvent(s.db, {
      correlation_id: "addendum-1",
      rfp_id: s.rfp_id,
      event_type: READ_EVENT,
      actor_type: "system",
      actor_id: "rfp.readAddendumAnswers",
      related_object_type: "package_item",
      related_object_id: "pi-1",
      metadata: { answers: [{ key: "a1", package_item_id: "pi-1", file: "Addendum 1.pdf", locator: null, question: "Is pricing fixed?", answer: "Yes.", quote: "Yes.", buyer_question_id: null, requirement_id: null, label: null }] },
    });
    const ctx = { db: s.db, principal: asAsk };
    expect(await act("buyer_suggestion_drop").preview!({ rfp_id: s.rfp_id, key: "s1" }, ctx)).toMatchObject({ from: "buyer_file" });
    expect(await act("addendum_answer_drop").preview!({ rfp_id: s.rfp_id, key: "a1" }, ctx)).toMatchObject({ from: "buyer_file" });
    // The person's own wording is theirs.
    expect(await act("buyer_suggestion_keep").preview!({ rfp_id: s.rfp_id, key: "s1", question: "Must they be insurers?" }, ctx)).not.toHaveProperty("from");
  });
});

describe("slice A's definitions", () => {
  it("each name the RFP they act on", () => {
    const names = [
      "answer_restore", "answer_send_back", "answer_approve", "answer_edit", "answer_write",
      "sme_question_draft", "sme_question_due_set", "sme_question_send", "sme_answer_record",
      "buyer_question_add", "buyer_question_edit", "buyer_question_drop", "buyer_suggestion_keep", "buyer_suggestion_drop", "buyer_questions_suggest", "addendum_answer_drop",
      "buyer_questions_mark_sent", "buyer_answer_record", "addendum_answer_record",
    ] as const;
    for (const name of names) expect(act(name).rfp?.({ rfp_id: "r1" } as never), name).toBe("r1");
    for (const name of names) expect(act(name).closedOk, name).toBeFalsy();
  });
});
