import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ASK_FIXTURE_NOW, seedAskFixture } from "@/lib/ask/eval/fixture";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { answerMark, answerMarks, type MarkFacts } from "./answer-marks";
import { filterCounts, needsYou, openingShow, shows } from "./answer-mark";
import { editRequirement } from "@/lib/extract/edit";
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
      db.insert(S.proposed_changes).values({ rfp_id: fx.rfps.DRAFT, source, batch_id: "t", target_type: "response_item", target_id, base_version: 1, base_text: "x", current_version: 1, proposed_text: "y", decision: "pending", created_by: "writer" }).run();
    wait(a.requirement_id, "word");
    wait(b.requirement_id, "best_guess");
    const clean = cleanAnswerIds(db, fx.rfps.DRAFT);
    expect(clean).not.toContain(a.answer_id);
    expect(clean).not.toContain(b.answer_id);
    const { marks } = answerMarks(db, fx.rfps.DRAFT);
    expect([marks.get(a.requirement_id), marks.get(b.requirement_id)]).toEqual(["proposed_change", "best_guess"]);
  });

  it("approving an answer after its question changed settles it, and a later change marks it again", () => {
    const { db, fx } = seeded();
    const q = Object.values(fx.questions).find((x) => x.state === "clean" && x !== fx.questions["#32"])!;
    const change = (text: string) => {
      const row = db.select().from(S.requirements).where(eq(S.requirements.requirement_id, q.requirement_id)).get()!;
      expect(editRequirement(db, { rfp_id: fx.rfps.DRAFT, requirement_id: q.requirement_id, actor_id: "a.b", text, label: row.source_label, mandatory_level: row.mandatory_level, kind: row.kind }).ok).toBe(true);
      return Date.parse(db.select({ at: S.workflow_events.event_at }).from(S.workflow_events).where(eq(S.workflow_events.related_object_id, q.requirement_id)).all().at(-1)!.at);
    };
    const mark = () => answerMarks(db, fx.rfps.DRAFT).marks.get(q.requirement_id);
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const at = change("Describe the plan. Include the year.");
    expect(mark()).toBe("question_changed");
    db.update(S.response_items).set({ status: "approved", final_approved_at: new Date(at + 1).toISOString() }).where(eq(S.response_items.response_item_id, q.answer_id!)).run();
    expect(mark()).toBe("approved");
    vi.setSystemTime(at + 60_000);
    change("Describe the plan. Include the year and the city.");
    expect(mark()).toBe("question_changed");
  });

  it("a best guess written on an older version no longer marks its answer, drafted or not", () => {
    const { db, fx } = seeded();
    const drafted = Object.values(fx.questions).find((x) => x.state === "clean" && x !== fx.questions["#32"])!;
    const empty = Object.values(fx.questions).find((x) => !x.answer_id)!;
    for (const [target_id, base_version] of [[drafted.requirement_id, 0], [empty.requirement_id, 1]] as const)
      db.insert(S.proposed_changes).values({ rfp_id: fx.rfps.DRAFT, source: "best_guess", batch_id: "t", target_type: "response_item", target_id, base_version, base_text: "", current_version: base_version, proposed_text: "y", decision: "pending", created_by: "system" }).run();
    const { marks } = answerMarks(db, fx.rfps.DRAFT);
    expect([marks.get(drafted.requirement_id), marks.get(empty.requirement_id)]).toEqual(["to_read", "not_drafted"]);
  });

  it("the Document opens on Needs you for a writer with answers to settle, and on All for a reader unless a link opened an answer", () => {
    const at = { asked: undefined, needs: 3, canWrite: true, answerOpened: false };
    expect(openingShow(at)).toBe("needs");
    expect(openingShow({ ...at, needs: 0 })).toBe("all");
    // The open answer stays, even when the last answer that needed a person was settled elsewhere.
    expect(openingShow({ ...at, needs: 0, answerOpened: true })).toBe("needs");
    expect(openingShow({ ...at, canWrite: false })).toBe("all");
    expect(openingShow({ ...at, canWrite: false, answerOpened: true })).toBe("needs");
    expect(openingShow({ ...at, canWrite: false, asked: "needs" })).toBe("needs");
    expect(openingShow({ ...at, asked: "nonsense" })).toBe("needs");
  });

  it("marks a blank To confirm, and the counts read the same marks", () => {
    const { db, fx } = seeded();
    const q = Object.values(fx.questions).find((x) => x.state === "clean" && x !== fx.questions["#32"])!;
    db.update(S.response_items).set({ response_text: "TSI was founded in [To confirm: founding year]." }).where(eq(S.response_items.response_item_id, q.answer_id!)).run();
    const marks = answerMarks(db, fx.rfps.DRAFT).marks;
    expect(marks.get(q.requirement_id)).toBe("to_confirm");
    const counts = filterCounts(marks);
    expect(counts.all).toBe(20);
    expect(counts.needs).toBe([...marks.values()].filter((m) => m !== "clean" && m !== "approved").length);
    expect(counts.approved).toBe(Object.values(fx.questions).filter((x) => x.state === "approved").length);
  });

  it("Needs you, clean and approved add up to All, and the clean count is Approve N clean's, with a blank, a best guess and a moved question", () => {
    const { db, fx } = seeded();
    const [a, b, c] = Object.values(fx.questions).filter((x) => x.state === "clean" && x !== fx.questions["#32"]);
    db.update(S.response_items).set({ response_text: "TSI was founded in [To confirm: founding year]." }).where(eq(S.response_items.response_item_id, a.answer_id!)).run();
    db.insert(S.proposed_changes).values({ rfp_id: fx.rfps.DRAFT, source: "best_guess", batch_id: "t", target_type: "response_item", target_id: b.requirement_id, base_version: 1, base_text: "x", current_version: 1, proposed_text: "y", decision: "pending", created_by: "writer" }).run();
    const row = db.select().from(S.requirements).where(eq(S.requirements.requirement_id, c.requirement_id)).get()!;
    const moved = editRequirement(db, { rfp_id: fx.rfps.DRAFT, requirement_id: c.requirement_id, actor_id: "a.b", text: `${row.requirement_text} Include the year.`, label: row.source_label, mandatory_level: row.mandatory_level, kind: row.kind });
    expect(moved.ok, moved.message).toBe(true);
    const { marks, clean } = answerMarks(db, fx.rfps.DRAFT);
    expect([marks.get(a.requirement_id), marks.get(b.requirement_id), marks.get(c.requirement_id)]).toEqual(["to_confirm", "best_guess", "question_changed"]);
    const counts = filterCounts(marks);
    expect(counts.clean).toBe(clean);
    expect(counts.needs + counts.clean + counts.approved).toBe(counts.all);
    for (const [id, m] of marks) expect([shows("needs", m), shows("clean", m), shows("approved", m)].filter(Boolean), id).toHaveLength(1);
  });

  it("an approval held for Undo counts as approved at once, and a question with no mark needs a person", () => {
    const { db, fx } = seeded();
    const { marks } = answerMarks(db, fx.rfps.DRAFT);
    const [id] = [...marks].find(([, m]) => m === "to_read" || m === "to_confirm" || m === "not_drafted")!;
    const before = filterCounts(marks);
    const after = filterCounts(marks, new Set([id]));
    expect([after.needs, after.approved]).toEqual([before.needs - 1, before.approved + 1]);
    expect(needsYou(undefined)).toBe(true);
  });
});

describe("needsOrder (D-658)", () => {
  const marks = new Map<string, import("./answer-mark").AnswerMark>([["a", "clean"], ["b", "not_drafted"], ["c", "to_read"], ["d", "best_guess"], ["e", "approved"]]);
  const answers = ["a", "b", "c", "d", "e"].map((id) => ({ requirement_id: id, mine: id === "d" }));
  it("walks Needs you in reading order, mine first when asked, rows a run is writing last, held approvals gone", async () => {
    const { needsOrder, stepFrom } = await import("./answer-mark");
    expect(needsOrder(answers, marks)).toEqual(["b", "c", "d"]);
    expect(needsOrder(answers, marks, { mineFirst: true })).toEqual(["d", "b", "c"]);
    expect(needsOrder(answers, marks, { running: true })).toEqual(["c", "d", "b"]);
    expect(needsOrder(answers, marks, { held: new Set(["c"]) })).toEqual(["b", "d"]);
    expect([stepFrom(["b", "c", "d"], "c", 1), stepFrom(["b", "c", "d"], "c", -1), stepFrom(["b", "c", "d"], "d", 1), stepFrom(["b", "d"], "c", 1)]).toEqual(["d", "b", null, "b"]);
  });
});
