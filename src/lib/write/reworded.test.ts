import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { AiGateway, JudgeResult } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { COPIED_ACTION, REWORDED_KIND, linkReworded, sameAnswerSource, sameQuestionNote, sameQuestions, unlinkSameQuestion, copySameAnswer } from "./reworded";

const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "RFP", issuer_name: "City of Springfield", lifecycle_state: "drafting" }).returning().get();
  const q = (text: string, ordinal: number) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", ordinal }).returning().get();
  const checks = q("Describe your background check process for employees.", 0);
  const newTraining = q("Describe your training program for new agents.", 1);
  const screening = q("What is your process for conducting background checks on staff?", 2);
  const oldTraining = q("Describe your ongoing training for existing agents.", 3);
  const hours = q("Describe your background check process for employees, please.", 4);
  return { db, rfp_id: rfp.rfp_id, checks, newTraining, screening, oldTraining, hours };
}

const answer = (db: Db, rfp_id: string, requirement_id: string, text: string, version = 1, status: "drafted" | "approved" = "drafted") =>
  db.insert(S.response_items).values({ rfp_id, requirement_id, version, response_text: text, status, source_content_item_ids: ["lib-1"] }).returning().get();

/** A judge that knows which pairs are the same question, and a meaning model that puts every pair close. */
function gateway(same: Array<[string, string]>, calls: { judge: number } = { judge: 0 }): AiGateway {
  const key = (a: string, b: string) => [a, b].sort().join("|");
  const yes = new Set(same.map(([a, b]) => key(a, b)));
  return {
    generate: async () => {
      throw new Error("no drafting here");
    },
    embed: async (texts) => texts.map(() => Float32Array.from([1, 0, 0])),
    judge: async (state, questions): Promise<JudgeResult> => {
      calls.judge++;
      const p = yes.has(key(String(state.question_a), String(state.question_b))) ? 0.93 : 0.12;
      return { adapter: "typesafe", calibrated: true, answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: p })), usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub" };
    },
  };
}

afterEach(() => {
  delete process.env.EMBEDDINGS;
});

describe("finding reworded questions", () => {
  it("links word-for-word repeats with no model, and nothing else", () => {
    const { db, rfp_id, checks, hours, screening } = seed();
    const groups = sameQuestions(db, rfp_id);
    expect(groups.get(hours.requirement_id)).toEqual({ primary_id: checks.requirement_id, others: [hours.requirement_id] });
    expect(groups.has(screening.requirement_id)).toBe(false);
  });

  it("drops a word-for-word link as soon as a question's words or its place change, though the links are kept between reads", () => {
    const { db, rfp_id, checks, hours } = seed();
    const again = seed();
    expect(sameQuestions(db, rfp_id).has(hours.requirement_id)).toBe(true);
    // Another RFP with the same questions has its own ids, so its own links.
    expect(sameQuestions(again.db, again.rfp_id).get(again.hours.requirement_id)?.primary_id).toBe(again.checks.requirement_id);
    db.update(S.requirements).set({ requirement_text: "Describe your parking for visitors." }).where(eq(S.requirements.requirement_id, hours.requirement_id)).run();
    expect(sameQuestions(db, rfp_id).has(hours.requirement_id)).toBe(false);
    db.update(S.requirements).set({ requirement_text: hours.requirement_text }).where(eq(S.requirements.requirement_id, hours.requirement_id)).run();
    expect(sameQuestions(db, rfp_id).has(hours.requirement_id)).toBe(true);
    // A sub-question is never the same as the question it sits under.
    db.update(S.requirements).set({ parent_requirement_id: checks.requirement_id }).where(eq(S.requirements.requirement_id, hours.requirement_id)).run();
    expect(sameQuestions(db, rfp_id).has(hours.requirement_id)).toBe(false);
  });

  it("asks the judge about close pairs, links what it calls the same, and reads each pair once", async () => {
    const { db, rfp_id, checks, screening, hours, newTraining, oldTraining } = seed();
    const calls = { judge: 0 };
    const gw = gateway([[checks.requirement_text, screening.requirement_text], [screening.requirement_text, hours.requirement_text], [checks.requirement_text, hours.requirement_text]], calls);
    const report = await linkReworded(db, gw, rfp_id, "c1");
    expect(report.judged).toBeGreaterThan(0);
    const g = sameQuestions(db, rfp_id);
    expect(g.get(screening.requirement_id)).toEqual({ primary_id: checks.requirement_id, others: [screening.requirement_id, hours.requirement_id] });
    // Close in meaning, but the judge says new and existing agents are different questions.
    expect(g.has(newTraining.requirement_id)).toBe(false);
    expect(g.has(oldTraining.requirement_id)).toBe(false);

    // Same questions: nothing to read. A new question: only its own pairs are read.
    const before = calls.judge;
    await linkReworded(db, gw, rfp_id, "c2");
    expect(calls.judge).toBe(before);
    db.insert(S.requirements).values({ rfp_id, requirement_text: "How are staff screened before hire?", normalized_requirement: "x", category: "general", kind: "question", ordinal: 5 }).run();
    await linkReworded(db, gw, rfp_id, "c3");
    expect(calls.judge - before).toBeLessThanOrEqual(5);
    expect(db.select().from(S.jobs).where(eq(S.jobs.kind, REWORDED_KIND)).all()).toHaveLength(1);
  });

  it("keeps a pair's link while its words stand, and drops it when a question is corrected", async () => {
    const { db, rfp_id, checks, screening } = seed();
    await linkReworded(db, gateway([[checks.requirement_text, screening.requirement_text]]), rfp_id, "c1");
    expect(sameQuestions(db, rfp_id).has(screening.requirement_id)).toBe(true);
    db.update(S.requirements).set({ requirement_text: "Describe your drug testing policy." }).where(eq(S.requirements.requirement_id, screening.requirement_id)).run();
    expect(sameQuestions(db, rfp_id).has(screening.requirement_id)).toBe(false);
  });

  it("never links two fields of one form question (PECO's contact rows), and still links a question asked again on the same sheet", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "RFP", issuer_name: "PECO", lifecycle_state: "drafting" }).returning().get();
    const q = (text: string, ordinal: number, cell: string) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", ordinal, answer_slot: { sheet: "1.Bidder", cell, checksum: "book-a" } }).returning().get();
    const ask = "1\tPlease identify one individual to lead your response to this RFP.";
    q(`${ask}\tContact Person`, 0, "H7");
    const title = q(`${ask}\tPosition Title`, 1, "H8");
    q(`${ask}\tPhone Number`, 2, "H9");
    // One questionnaire sheet answers every question in its own cell: a question asked again there is still the same question.
    const checks = q("Describe your background check process for employees.", 3, "C5");
    const again = q("Describe your background check process for employees, please.", 4, "C40");
    // A category column, and an empty first cell, leave the question in the last cell: these still link.
    const category = q("Security\tDescribe your background check process for staff.", 5, "D5");
    const categoryAgain = q("Security\tDescribe your background check process for staff, please.", 6, "D6");
    const blank = q("\tDescribe how TSI trains new collectors on privacy rules.", 7, "E5");
    const blankAgain = q("\tDescribe how TSI trains new collectors on privacy rules, please.", 8, "E6");
    const groups = sameQuestions(db, rfp.rfp_id);
    expect(groups.has(title.requirement_id)).toBe(false);
    expect(groups.get(again.requirement_id)).toEqual({ primary_id: checks.requirement_id, others: [again.requirement_id] });
    expect(groups.get(categoryAgain.requirement_id)?.primary_id).toBe(category.requirement_id);
    expect(groups.get(blankAgain.requirement_id)?.primary_id).toBe(blank.requirement_id);
  });

  it("never asks the judge about two fields of one form question, and drops a link stored before that rule", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "RFP", issuer_name: "PECO", lifecycle_state: "drafting" }).returning().get();
    const q = (text: string, ordinal: number) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", ordinal }).returning().get();
    const contact = q("1\tPlease name one person for this RFP.\tContact Person", 0);
    const title = q("1\tPlease name one person for this RFP.\tPosition Title", 1);
    const calls = { judge: 0 };
    await linkReworded(db, gateway([[contact.requirement_text, title.requirement_text]], calls), rfp.rfp_id, "c1");
    expect(calls.judge).toBe(0);
    expect(sameQuestions(db, rfp.rfp_id).size).toBe(0);
    const job = db.select().from(S.jobs).where(eq(S.jobs.kind, REWORDED_KIND)).get()!;
    const result = job.result as { links: unknown[] };
    db.update(S.jobs).set({ result: { ...result, links: [{ a: contact.requirement_id, b: title.requirement_id, p: 0.93, via: "judge" }] } }).where(eq(S.jobs.job_id, job.job_id)).run();
    expect(sameQuestions(db, rfp.rfp_id).size).toBe(0);
  });

  it("links on words alone when there is no judge", async () => {
    const { db, rfp_id, screening, hours } = seed();
    process.env.EMBEDDINGS = "off";
    const gw: AiGateway = { ...gateway([]), judge: async () => { throw new Error("no key"); } };
    const report = await linkReworded(db, gw, rfp_id, "c1");
    expect(report.stopped).toMatch(/no judge/);
    const g = sameQuestions(db, rfp_id);
    expect(g.has(hours.requirement_id)).toBe(true);
    expect(g.has(screening.requirement_id)).toBe(false);
  });
});

describe("using the same answer", () => {
  it("keeps this question's own cells beside the answer when it copies the words (D-563)", () => {
    const { db, rfp_id, checks, hours } = seed();
    answer(db, rfp_id, checks.requirement_id, "TSI runs a seven-year criminal check on every hire.");
    db.insert(S.response_items).values({ rfp_id, requirement_id: hours.requirement_id, version: 1, response_text: "Checks vary.", fields: { C9: "Seven years" } }).run();
    const r = copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: NIKKI });
    expect(r.ok && [r.response_item!.version, r.response_item!.fields]).toEqual([2, { C9: "Seven years" }]);
  });

  it("copies the first question's answer as a new draft, and never its approval", () => {
    const { db, rfp_id, checks, hours } = seed();
    const first = answer(db, rfp_id, checks.requirement_id, "TSI runs a seven-year criminal check on every hire.", 1, "approved");
    expect(sameAnswerSource(db, rfp_id, hours.requirement_id)?.response_item_id).toBe(first.response_item_id);
    expect(sameAnswerSource(db, rfp_id, checks.requirement_id)).toBeNull();

    const r = copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: NIKKI });
    expect(r.ok).toBe(true);
    expect(r.response_item).toMatchObject({ version: 1, status: "drafted", response_text: first.response_text, edited_by: NIKKI });
    expect(r.response_item!.change_history.at(-1)).toMatchObject({ action: COPIED_ACTION, from_response_item_id: first.response_item_id });
    const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.related_object_id, r.response_item!.response_item_id)).get()!;
    expect(ev).toMatchObject({ event_type: "response_item.drafted", actor_id: NIKKI });
    expect(ev.metadata).toMatchObject({ source: "same_question", from_requirement_id: checks.requirement_id });
    // Already the same words: nothing to write.
    expect(copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: NIKKI }).ok).toBe(false);
  });

  it("keeps the run the copied words came from, so their open questions and claims stay traced (D-615)", () => {
    const { db, rfp_id, checks, hours } = seed();
    const person = db.insert(S.people).values({ name: "Pat Writer" }).returning().get();
    db.insert(S.accounts).values({ person_id: person.person_id, actor_id: "pat.writer", role: "writer" }).run();
    const first = answer(db, rfp_id, checks.requirement_id, "TSI runs a seven-year criminal check on every hire.");
    db.update(S.response_items).set({ ai_run_id: "run-1" }).where(eq(S.response_items.response_item_id, first.response_item_id)).run();
    expect(copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: "pat.writer" }).response_item).toMatchObject({ ai_run_id: "run-1" });
  });

  it("says when the answers drift apart, or the first moved on after the copy", () => {
    const { db, rfp_id, checks, hours } = seed();
    const first = answer(db, rfp_id, checks.requirement_id, "TSI runs a seven-year criminal check on every hire.");
    copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: NIKKI });
    expect(sameQuestionNote(db, rfp_id, hours.requirement_id)).toMatchObject({ primary_id: checks.requirement_id, drift: false, behind: false, source: { response_item_id: first.response_item_id } });
    expect(sameQuestionNote(db, rfp_id, checks.requirement_id)).toMatchObject({ primary_id: null, others: [hours.requirement_id], drift: false });

    answer(db, rfp_id, checks.requirement_id, "Background checks are handled by each client's own vendor under their contract terms.", 2);
    const note = sameQuestionNote(db, rfp_id, hours.requirement_id)!;
    expect(note.behind).toBe(true);
    expect(note.drift).toBe(true);
    expect(sameQuestionNote(db, rfp_id, checks.requirement_id)!.drift).toBe(true);
    expect(copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: NIKKI, open: 1 })).toMatchObject({ ok: true });
    expect(sameQuestionNote(db, rfp_id, hours.requirement_id)).toMatchObject({ behind: false, drift: false });
  });

  it("refuses a copy on top of a newer save", () => {
    const { db, rfp_id, checks, hours } = seed();
    answer(db, rfp_id, checks.requirement_id, "TSI runs a seven-year criminal check on every hire.");
    answer(db, rfp_id, hours.requirement_id, "Someone wrote this.", 1);
    answer(db, rfp_id, hours.requirement_id, "Someone wrote this again.", 2);
    expect(copySameAnswer(db, { rfp_id, requirement_id: hours.requirement_id, actor_id: NIKKI, open: 1 })).toMatchObject({ ok: false });
  });

  it("\"Not the same\" unlinks the question for good", async () => {
    const { db, rfp_id, checks, screening, hours } = seed();
    await linkReworded(db, gateway([[checks.requirement_text, screening.requirement_text], [checks.requirement_text, hours.requirement_text], [screening.requirement_text, hours.requirement_text]]), rfp_id, "c1");
    expect(unlinkSameQuestion(db, { rfp_id, requirement_id: screening.requirement_id, actor_id: NIKKI }).ok).toBe(true);
    const g = sameQuestions(db, rfp_id);
    expect(g.has(screening.requirement_id)).toBe(false);
    expect(g.get(hours.requirement_id)?.primary_id).toBe(checks.requirement_id);
    expect(unlinkSameQuestion(db, { rfp_id, requirement_id: screening.requirement_id, actor_id: NIKKI }).ok).toBe(false);
  });
});
