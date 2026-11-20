import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { composeLinkEmail } from "@/lib/email/send";
import { expertEmailWords, sendToExpert } from "./send-to-expert";

// Signet Lite B6: one press sends one expert every question waiting for them that the press names.
const mailed = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/email/send", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/email/send")>();
  return {
    ...real,
    emailLink: async (_db: unknown, input: Record<string, unknown>) => {
      mailed.push(input);
      return { sent: true, to: "Xena Patel" };
    },
  };
});

beforeEach(() => {
  mailed.length = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-16T15:00:00.000Z") });
});
afterEach(() => vi.useRealTimers());

const SEND = REGISTRY.sme_questions_send_to_expert as unknown as ActionDef;
const JOANA: Principal = { person_id: "p-joana", actor_id: "joana.silva", role: "writer", via: "button", correlation_id: "b6-1" };

function setup(n = 3) {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joana", name: "Joana Silva" },
      { person_id: "p-xena", name: "Xena Patel", email: "xena@example.com" },
      { person_id: "p-wyn", name: "Wyn Okafor" },
    ])
    .run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Cedar Plains", issuer_name: "Cedar Plains", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const requirement_id = db
    .insert(S.requirements)
    .values({ rfp_id, ordinal: 1, requirement_text: "Provide your rate card.", normalized_requirement: "provide your rate card.", category: "pricing", kind: "question", source_label: "4.2" })
    .returning()
    .get().requirement_id;
  const ask = (subject: string, person = "p-xena") =>
    db
      .insert(S.sme_questions)
      .values({ rfp_id, requirement_id, response_item_id: null, domain: "pricing", sme_person_id: person, subject, body: `${subject}?`, status: "pending_dispatch_approval" })
      .returning()
      .get().sme_question_id;
  const ids = Array.from({ length: n }, (_, k) => ask(`Question ${k + 1}`));
  return { db, rfp_id, ids, ask };
}

const statusOf = (db: ReturnType<typeof setup>["db"], id: string) => db.select().from(S.sme_questions).where(eq(S.sme_questions.sme_question_id, id)).get()!.status;

describe("send an expert their waiting questions (Signet Lite B6)", () => {
  it("sends 3 questions on one link with exactly 1 email whose body holds all 3", async () => {
    const s = setup();
    const r = await runAction(SEND, JOANA, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: s.ids }, { db: s.db });
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("Sent 3 questions to Xena Patel."), path: expect.stringMatching(/^\/r\//) });
    expect(mailed).toHaveLength(1);
    expect(mailed[0]).toMatchObject({ count: 3, review_ids: expect.any(Array) });
    expect((mailed[0].review_ids as string[]).length).toBe(3);
    for (const k of [1, 2, 3]) expect(mailed[0].body).toContain(`${k}. Question ${k}`);
    expect(s.db.select().from(S.expert_desks).all()).toHaveLength(1);
    expect(s.ids.map((id) => statusOf(s.db, id))).toEqual(["awaiting_response", "awaiting_response", "awaiting_response"]);
  });

  it("writes the one email as a count with every question in it", () => {
    const words = expertEmailWords({ questions: [{ subject: "Fee", body: "What is the fee?" }, { subject: "Term", body: "How long?" }] });
    const mail = composeLinkEmail({ kind: "expert_question", person_id: "p", path: "/r/x", requested_by: "a", review_ids: ["1", "2"], ...words, url: "https://x/r/x", to_name: "Xena Patel", from_name: "Joana Silva", rfp: "Cedar Plains" });
    expect(mail.subject).toBe("2 questions from Joana Silva about Cedar Plains");
    expect(mail.text).toContain("1. Fee\nWhat is the fee?\n\n2. Term\nHow long?");
    expect(expertEmailWords({ questions: [{ subject: "Fee", body: "What is the fee?" }] })).toEqual({ count: 1, topic: "Fee", body: "What is the fee?" });
  });

  it("leaves the first two waiting when the third cannot go", async () => {
    const s = setup();
    s.db.update(S.sme_questions).set({ status: "withdrawn" }).where(eq(S.sme_questions.sme_question_id, s.ids[2])).run();
    const r = sendToExpert(s.db, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: s.ids, actor_id: "joana.silva" });
    expect(r).toEqual({ ok: false, message: "A question on this press was already sent or closed. Reload the page and try again." });
    expect(statusOf(s.db, s.ids[0])).toBe("pending_dispatch_approval");
    expect(statusOf(s.db, s.ids[1])).toBe("pending_dispatch_approval");
    expect(s.db.select().from(S.review_requests).all()).toHaveLength(0);
    expect(mailed).toHaveLength(0);
  });

  it("sends only the three it named when a fourth arrives after the page loaded", async () => {
    const s = setup();
    const fourth = s.ask("Question 4");
    const r = await runAction(SEND, JOANA, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: s.ids }, { db: s.db });
    expect(r).toMatchObject({ ok: true });
    expect(statusOf(s.db, fourth)).toBe("pending_dispatch_approval");
    expect(mailed[0].body).not.toContain("Question 4");
  });

  it("puts questions on the link the expert already has, emails nothing, and never says Sent", async () => {
    const s = setup(2);
    await runAction(SEND, JOANA, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: [s.ids[0]] }, { db: s.db });
    mailed.length = 0;
    const r = await runAction(SEND, JOANA, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: [s.ids[1]] }, { db: s.db });
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("On Xena Patel's link now: 1 question.") });
    expect(JSON.stringify(r)).not.toContain("Sent");
    expect(mailed).toHaveLength(0);
    expect(s.db.select().from(S.expert_desks).all()).toHaveLength(1);
  });

  it("refuses a question for someone else, on another RFP, or none at all", async () => {
    const s = setup(1);
    const wyn = s.ask("For Wyn", "p-wyn");
    expect(sendToExpert(s.db, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: [s.ids[0], wyn], actor_id: "joana.silva" })).toEqual({
      ok: false,
      message: "A question on this press is no longer for Xena Patel. Reload the page and try again.",
    });
    expect(sendToExpert(s.db, { rfp_id: "other", sme_person_id: "p-xena", sme_question_ids: s.ids, actor_id: "joana.silva" })).toMatchObject({ ok: false });
    expect(sendToExpert(s.db, { rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: [], actor_id: "joana.silva" })).toEqual({ ok: false, message: "Choose at least one question." });
    expect(await SEND.preview!({ rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: [s.ids[0], wyn] }, { db: s.db, principal: JOANA })).toMatchObject({ ok: false });
  });

  it("is a person's confirm act with no Undo, and its card names the count and the expert", async () => {
    const s = setup(2);
    expect(SEND.class).toBe("confirm");
    expect(SEND.undo).toBe("none");
    expect(SEND.person).toEqual([]);
    expect(await SEND.preview!({ rfp_id: s.rfp_id, sme_person_id: "p-xena", sme_question_ids: s.ids }, { db: s.db, principal: JOANA })).toMatchObject({
      says: expect.stringMatching(/^Send 2 questions to Xena Patel under your name, on a new link/),
      shows: { questions: ["Question 1", "Question 2"] },
    });
  });
});
