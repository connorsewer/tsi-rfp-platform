import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { editRequirement, joinWithNext, splitRow } from "@/lib/extract/edit";
import { answerNotes, notesContext } from "./answer-notes";
import { questionChangedSince } from "./question-changed";

/** D-521: an answer written on words its question no longer has is marked; one written after the change is not. */
function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "1.1", category: "security", kind: "question", mandatory_level: "mandatory", requirement_text: "Describe your 24 hour support.", normalized_requirement: "Describe your 24 hour support." }).returning().get();
  const edit = (text: string) => expect(editRequirement(db, { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, actor_id: "nikki.parker", text, label: "1.1", mandatory_level: "mandatory", kind: "question" })).toMatchObject({ ok: true });
  const answer = (at: string) => db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "We answer around the clock.", status: "drafted", created_at: at }).returning().get();
  const marked = (a: { response_item_id: string; requirement_id: string; created_at: string }) => questionChangedSince(db, [a]).has(a.response_item_id);
  return { db, rfp_id: rfp.rfp_id, q, edit, answer, marked };
}

describe("an answer whose question changed after it was written (D-521)", () => {
  it("is marked when a person corrects the question's words after the draft", () => {
    const { edit, answer, marked } = seed();
    const a = answer("2000-01-01T00:00:00.000Z");
    expect(marked(a)).toBe(false);
    edit("Describe your 4 hour support.");
    expect(marked(a)).toBe(true);
  });

  it("is not marked when the change came before the draft, or when the words were changed back", () => {
    const { edit, answer, marked } = seed();
    edit("Describe your 4 hour support.");
    const later = answer(new Date(Date.now() + 60_000).toISOString());
    expect(marked(later)).toBe(false);
    const { edit: edit2, answer: answer2, marked: marked2 } = seed();
    const a = answer2("2000-01-01T00:00:00.000Z");
    edit2("Describe your 4 hour support.");
    edit2("Describe your 24 hour support.");
    expect(marked2(a)).toBe(false);
  });

  it("does not mark an answer whose question has no change", () => {
    const { answer, marked } = seed();
    expect(marked(answer("2000-01-01T00:00:00.000Z"))).toBe(false);
  });

  it("is marked when a person splits the question or joins the next row into it", () => {
    const { db, rfp_id, q, answer, marked } = seed();
    const a = answer("2000-01-01T00:00:00.000Z");
    expect(splitRow(db, { rfp_id, requirement_id: q.requirement_id, second_starts: "support", first_kind: "question", second_kind: "question", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(marked(a)).toBe(true);

    const j = seed();
    const b = j.answer("2000-01-01T00:00:00.000Z");
    const next = j.db.insert(S.requirements).values({ rfp_id: j.rfp_id, ordinal: 1, source_label: "1.2", category: "security", kind: "question", mandatory_level: "mandatory", requirement_text: "Include weekends.", normalized_requirement: "Include weekends." }).returning().get();
    expect(joinWithNext(j.db, { rfp_id: j.rfp_id, requirement_id: j.q.requirement_id, next_id: next.requirement_id, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(j.marked(b)).toBe(true);
  });

  it("shows as a note under the answer, where Answers and the Document read their notes", () => {
    const { db, rfp_id, q, edit, answer } = seed();
    const a = answer("2000-01-01T00:00:00.000Z");
    const notes = () => answerNotes(db, notesContext(db, rfp_id, new Map()), { requirement_id: q.requirement_id, item: { response_item_id: a.response_item_id, status: a.status, source_content_item_ids: [] } }).map((n) => n.type);
    expect(notes()).not.toContain("question_changed");
    edit("Describe your 4 hour support.");
    expect(notes()).toContain("question_changed");
  });

  it("links to the question's row, and says so plainly when the answer was approved", () => {
    const { db, rfp_id, q, edit, answer } = seed();
    const a = answer("2000-01-01T00:00:00.000Z");
    edit("Describe your 4 hour support.");
    const note = (status: string) => answerNotes(db, notesContext(db, rfp_id, new Map()), { requirement_id: q.requirement_id, item: { response_item_id: a.response_item_id, status, source_content_item_ids: [] } }).find((n) => n.type === "question_changed");
    expect(note(a.status)).toMatchObject({ approved: false, href: `/rfps/${rfp_id}/requirements?req=${q.requirement_id}` });
    expect(note("approved")).toMatchObject({ approved: true, text: expect.stringMatching(/^This was approved/) });
  });
});
