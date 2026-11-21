import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordAnswer } from "@/lib/review/sme";
import { approveResponse, sendBack } from "@/lib/review/states";
import { openWork, stopping } from "@/lib/rfp/open-work";
import { finalQaStatus, signOffFinalQa, signOffRefusal, startFinalQa } from "./final-qa";
import { STARTED_BY_LAST_DONE } from "./final-qa-start";
import { submissionChecklist } from "./submission";

// D-528 is pending Connor, so these tests turn it on; the last describe holds it off.
// D-528 on its own: D-529 (SEND_CHECKS) stays off here, so each switch is tested apart. send-page.test.ts has both on.
beforeEach(() => {
  vi.stubEnv("FINAL_QA_START", "itself");
  vi.stubEnv("SEND_CHECKS", "all");
});
afterEach(() => vi.unstubAllEnvs());

const NIKKI = "nikki.parker";
const JOANA = "joana.costa";
const EXPERT = "mike.morris";
const NOW = new Date("2026-11-16T12:00:00.000Z");

/**
 * An RFP in drafting with two questions, the first approved and the second drafted and checked, a
 * mandatory instruction with no answer place, and no portal checks confirmed: every check the old
 * way held at the start or the sign-off is open.
 */
function seed() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: JOANA, name: "Joana Costa" }, { person_id: EXPERT, name: "Mike Morris" }]).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "QA RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const [q1, q2] = ["1.01", "1.02"].map((label, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, category: "security", requirement_text: label, normalized_requirement: label }).returning().get(),
  );
  db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 2, source_label: "2.01", category: "instructions", kind: "instruction", mandatory_level: "mandatory", requirement_text: "Sign every page.", normalized_requirement: "x" }).run();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI }).run();
  const open = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, response_text: "We encrypt data at rest.", status: "drafted" }).returning().get();
  db.insert(S.workflow_events)
    .values({ correlation_id: "test", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: open.response_item_id })
    .run();
  return { db, rfp_id: rfp.rfp_id, q2, open };
}

const state = (db: Db, rfp_id: string) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state;
const events = (db: Db) => db.select().from(S.workflow_events).all();
const approve = (db: Db, id: string, actor_id = JOANA) => {
  const r = approveResponse(db, { response_item_id: id, actor_id });
  if (!r.ok) throw new Error(r.error);
  return r.response_item;
};

describe("D-528: final QA starts by itself when the last question is done", () => {
  it("the last approval moves the RFP to final QA in the same act, under the approver's name", () => {
    const { db, rfp_id, open } = seed();
    approve(db, open.response_item_id);
    expect(state(db, rfp_id)).toBe("final_qa");
    const started = events(db).find((e) => e.event_type === "final_qa.started")!;
    expect(started).toMatchObject({ actor_id: JOANA, actor_type: "user", previous_state: "drafting", new_state: "final_qa", reason: STARTED_BY_LAST_DONE, correlation_id: `review-${open.response_item_id}` });
    expect(started.metadata).toMatchObject({ questions: 2, started_by_last_done: { response_item_id: open.response_item_id } });
    expect(finalQaStatus(db, rfp_id)).toMatchObject({ state: "in_qa", started_by: JOANA });
  });

  it("approving several answers in a row, as Approve N clean does (one approveResponse each), starts final QA once, on the last, under the presser's name", () => {
    const { db, rfp_id, open } = seed();
    const q3 = db.insert(S.requirements).values({ rfp_id, ordinal: 3, source_label: "1.03", category: "security", requirement_text: "1.03", normalized_requirement: "1.03" }).returning().get();
    const third = db.insert(S.response_items).values({ rfp_id, requirement_id: q3.requirement_id, response_text: "We log access.", status: "drafted" }).returning().get();
    db.insert(S.workflow_events).values({ correlation_id: "test", rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: third.response_item_id }).run();
    for (const id of [open.response_item_id, third.response_item_id]) approve(db, id, NIKKI);
    const starts = events(db).filter((e) => e.event_type === "final_qa.started");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ actor_id: NIKKI, correlation_id: `review-${third.response_item_id}` });
    expect(state(db, rfp_id)).toBe("final_qa");
  });

  it("an approval that leaves a question open moves nothing", () => {
    const { db, rfp_id, open } = seed();
    db.insert(S.requirements).values({ rfp_id, ordinal: 3, source_label: "1.03", category: "security", requirement_text: "1.03", normalized_requirement: "1.03" }).run();
    approve(db, open.response_item_id);
    expect(state(db, rfp_id)).toBe("drafting");
    expect(events(db).filter((e) => e.event_type === "final_qa.started")).toEqual([]);
  });

  it("sending back the approval that started it moves the RFP back, and the record reads as never started", () => {
    const { db, rfp_id, open } = seed();
    approve(db, open.response_item_id);
    const r = sendBack(db, { response_item_id: open.response_item_id, actor_id: NIKKI, reason: "Name the cipher." });
    expect(r.ok).toBe(true);
    expect(state(db, rfp_id)).toBe("drafting");
    const started = events(db).find((e) => e.event_type === "final_qa.started")!;
    const back = events(db).find((e) => e.event_type === "rfp.state_changed")!;
    expect(back).toMatchObject({ actor_id: NIKKI, previous_state: "final_qa", new_state: "drafting" });
    expect(back.metadata).toMatchObject({ reverses: started.event_id, reverses_type: "final_qa.started", response_item_id: open.response_item_id });
    expect(finalQaStatus(db, rfp_id)).toMatchObject({ state: "not_ready", notDone: 1 });
    // Approving again starts it again.
    const again = db.insert(S.response_items).values({ rfp_id, requirement_id: open.requirement_id, version: 2, response_text: "AES-256 at rest.", status: "drafted" }).returning().get();
    db.insert(S.workflow_events).values({ correlation_id: "test", rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: again.response_item_id }).run();
    approve(db, again.response_item_id, NIKKI);
    expect(finalQaStatus(db, rfp_id)).toMatchObject({ state: "in_qa", started_by: NIKKI });
  });

  it("sending back another answer leaves final QA started, and the sign-off records it as open (D-545)", () => {
    const { db, rfp_id, open } = seed();
    approve(db, open.response_item_id);
    const first = db.select().from(S.response_items).all().find((a) => a.response_item_id !== open.response_item_id)!;
    sendBack(db, { response_item_id: first.response_item_id, actor_id: NIKKI, reason: "Out of date." });
    expect(state(db, rfp_id)).toBe("final_qa");
    expect(signOffRefusal(db, rfp_id)).toBeNull();
  });

  it("after the sign-off, sending back the approval that started it moves nothing", () => {
    const { db, rfp_id, open } = seed();
    approve(db, open.response_item_id);
    expect(signOffFinalQa(db, { rfp_id, signed_off_by: NIKKI, note: "" })).toMatchObject({ ok: true });
    sendBack(db, { response_item_id: open.response_item_id, actor_id: NIKKI, reason: "One more change." });
    expect(state(db, rfp_id)).toBe("final_qa");
    expect(events(db).filter((e) => e.event_type === "rfp.state_changed")).toEqual([]);
  });

  it("page loads write nothing: reading the status, the open work and Send twice adds no event and moves no state", () => {
    const { db, rfp_id, open } = seed();
    // Every question done without an act in Signet (a write outside the acts): nothing starts on a read.
    db.update(S.response_items).set({ status: "approved" }).where(eq(S.response_items.response_item_id, open.response_item_id)).run();
    const before = events(db).length;
    for (let i = 0; i < 2; i++) {
      finalQaStatus(db, rfp_id);
      openWork(db, rfp_id, NOW);
      submissionChecklist(db, rfp_id, NOW);
    }
    expect(events(db)).toHaveLength(before);
    expect(state(db, rfp_id)).toBe("drafting");
    // The press stays for this case, and starts it.
    expect(startFinalQa(db, { rfp_id, started_by: NIKKI })).toMatchObject({ ok: true });
  });

  it("an expert's reply on the link, with every other question done, moves nothing: only a person's approval makes a question done", () => {
    const { db, rfp_id, q2 } = seed();
    const asked = db
      .insert(S.sme_questions)
      .values({ rfp_id, requirement_id: q2.requirement_id, domain: "security", subject: "Encryption", body: "Which cipher?", status: "awaiting_response" })
      .returning()
      .get();
    const r = recordAnswer(db, { sme_question_id: asked.sme_question_id, answer_text: "AES-256.", actor_id: EXPERT, actor_type: "user" });
    expect(r.ok).toBe(true);
    expect(state(db, rfp_id)).toBe("drafting");
    expect(events(db).filter((e) => e.event_type === "final_qa.started")).toEqual([]);
  });
});

describe("D-528: the sign-off and the send", () => {
  function inQa() {
    const s = seed();
    approve(s.db, s.open.response_item_id);
    return s;
  }

  it("B10: the sign-off note is optional, and the sign-off still names the person", () => {
    const { db, rfp_id } = inQa();
    const r = signOffFinalQa(db, { rfp_id, signed_off_by: NIKKI, note: "  " });
    expect(r.ok && r.status).toMatchObject({ state: "signed_off", signed_off_by: NIKKI, note: null });
    expect(signOffFinalQa(db, { rfp_id, signed_off_by: " ", note: "" })).toEqual({ ok: false, error: "Name the person signing off." });
  });

  it("B15 and B16: open mandatory rows and the Draft and Review checks refuse neither the start nor the sign-off, and each stops the send", () => {
    const { db, rfp_id } = inQa();
    expect(signOffRefusal(db, rfp_id)).toBeNull();
    const work = openWork(db, rfp_id, NOW);
    expect(stopping(work, "sign_off").map((i) => i.check)).toEqual([]);
    expect(stopping(work, "send").map((i) => i.check)).toEqual(expect.arrayContaining(["compliance_matrix", "draft_checks", "review_checks", "submit_checks", "final_qa"]));
    const rows = submissionChecklist(db, rfp_id, NOW).filter((i) => i.blocking && !i.ok);
    // Send shows a row for every item that stops it.
    expect(rows.map((i) => i.key).sort()).toEqual(
      stopping(work, "send")
        .map((i) => i.check)
        .sort(),
    );
    expect(rows.find((i) => i.key === "draft_checks")).toMatchObject({ label: "The Draft checks are confirmed", detail: expect.stringMatching(/^Still to confirm: /) });
  });

  it("the manual start, where it is still pressed, does not wait on the Draft checks", () => {
    const { db, rfp_id, open } = seed();
    db.update(S.response_items).set({ status: "approved" }).where(eq(S.response_items.response_item_id, open.response_item_id)).run();
    expect(startFinalQa(db, { rfp_id, started_by: NIKKI })).toMatchObject({ ok: true });
  });
});

describe("D-528 off (FINAL_QA_START=press): everything as before", () => {
  it("the last approval moves nothing; a person starts it, with the open Draft checks recorded (D-545)", () => {
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id, open } = seed();
    approve(db, open.response_item_id);
    expect(state(db, rfp_id)).toBe("drafting");
    expect(events(db).filter((e) => e.event_type === "final_qa.started")).toEqual([]);
    const work = openWork(db, rfp_id, NOW);
    expect(stopping(work, "final_qa_start").map((i) => i.check)).toEqual(["draft_checks"]);
    expect(startFinalQa(db, { rfp_id, started_by: NIKKI })).toMatchObject({ ok: true });
    expect(events(db).find((e) => e.event_type === "final_qa.started")!.metadata).toMatchObject({ open: [{ check: "draft_checks" }] });
    expect(submissionChecklist(db, rfp_id, NOW).some((i) => i.key === "draft_checks" || i.key === "review_checks")).toBe(false);
  });
});
