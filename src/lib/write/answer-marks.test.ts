import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { ASK_FIXTURE_NOW, seedAskFixture } from "@/lib/ask/eval/fixture";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { answerMark, answerMarks, markCounts, type MarkFacts } from "./answer-marks";
import { cleanAnswerIds } from "./clean-approve";

/** Lite Draft page: one mark per answer, from the same read as Approve N clean. */
function seeded() {
  vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
  const db = openDb(":memory:");
  try {
    return { db, fx: seedAskFixture(db, ASK_FIXTURE_NOW) };
  } finally {
    vi.useRealTimers();
  }
}

const none: MarkFacts = { drafted: true, approved: false, blanks: false, question_changed: false, proposed_change: false, best_guess: false, clean: false };

describe("answerMark", () => {
  it("picks the first that holds: To confirm, question changed, a waiting change, a best guess, then Library to read or clean", () => {
    const all = { ...none, blanks: true, question_changed: true, proposed_change: true, best_guess: true, clean: true };
    expect(answerMark(all)).toBe("to_confirm");
    expect(answerMark({ ...all, blanks: false })).toBe("question_changed");
    expect(answerMark({ ...all, blanks: false, question_changed: false })).toBe("proposed_change");
    expect(answerMark({ ...all, blanks: false, question_changed: false, proposed_change: false })).toBe("best_guess");
    expect(answerMark(none)).toBe("to_read");
    expect(answerMark({ ...none, clean: true })).toBe("clean");
    expect(answerMark({ ...none, approved: true })).toBe("approved");
  });

  it("never hides a blank inside a Library mark, even on an answer the checks call clean", () => {
    expect(answerMark({ ...none, clean: true, blanks: true })).toBe("to_confirm");
  });

  it("marks a question with no answer Not drafted, or Best guess when one waits", () => {
    expect(answerMark({ ...none, drafted: false })).toBe("not_drafted");
    expect(answerMark({ ...none, drafted: false, best_guess: true })).toBe("best_guess");
  });
});

describe("answerMarks", () => {
  it("shows Library clean exactly when Approve N clean would approve the answer", () => {
    const { db, fx } = seeded();
    const marks = answerMarks(db, fx.rfps.DRAFT).marks;
    const clean = new Set(cleanAnswerIds(db, fx.rfps.DRAFT));
    for (const q of Object.values(fx.questions)) expect(marks.get(q.requirement_id) === "clean", q.requirement_id).toBe(!!q.answer_id && clean.has(q.answer_id));
    expect([...marks.values()].filter((m) => m === "clean")).toHaveLength(clean.size);
  });

  it("marks #32 by its waiting change, and leaves it out of the clean list", () => {
    const { db, fx } = seeded();
    const q = fx.questions["#32"];
    expect(answerMarks(db, fx.rfps.DRAFT).marks.get(q.requirement_id)).toBe("proposed_change");
    expect(cleanAnswerIds(db, fx.rfps.DRAFT)).not.toContain(q.answer_id);
  });

  it("leaves out of the clean list an answer with a Word change waiting, and one with a best guess waiting, both keyed by the question (as upload.ts and guess-hold.ts write them)", () => {
    const { db, fx } = seeded();
    const [a, b] = Object.values(fx.questions).filter((x) => x.state === "clean" && x !== fx.questions["#32"]);
    expect(cleanAnswerIds(db, fx.rfps.DRAFT)).toEqual(expect.arrayContaining([a.answer_id, b.answer_id]));
    const wait = (target_id: string, source: "word" | "best_guess") =>
      db.insert(S.proposed_changes).values({ rfp_id: fx.rfps.DRAFT, source, batch_id: "t", target_type: "response_item", target_id, base_version: 1, base_text: "x", current_version: 1, proposed_text: "y", decision: "pending", created_by: "joana" }).run();
    wait(a.requirement_id, "word");
    wait(b.requirement_id, "best_guess");
    const clean = cleanAnswerIds(db, fx.rfps.DRAFT);
    expect(clean).not.toContain(a.answer_id);
    expect(clean).not.toContain(b.answer_id);
    const { marks } = answerMarks(db, fx.rfps.DRAFT);
    expect([marks.get(a.requirement_id), marks.get(b.requirement_id)]).toEqual(["proposed_change", "best_guess"]);
  });

  it("marks a blank To confirm, and the counts read the same marks", () => {
    const { db, fx } = seeded();
    const q = Object.values(fx.questions).find((x) => x.state === "clean" && x !== fx.questions["#32"])!;
    db.update(S.response_items).set({ response_text: "TSI was founded in [To confirm: founding year]." }).where(eq(S.response_items.response_item_id, q.answer_id!)).run();
    const marks = answerMarks(db, fx.rfps.DRAFT).marks;
    expect(marks.get(q.requirement_id)).toBe("to_confirm");
    const counts = markCounts(marks);
    expect(counts.all).toBe(20);
    expect(counts.to_confirm).toBe([...marks.values()].filter((m) => m === "to_confirm").length);
    expect(counts.not_approved).toBe(20 - Object.values(fx.questions).filter((x) => x.state === "approved").length);
  });
});
