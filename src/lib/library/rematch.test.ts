import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { applyRematch, planRematch, revertRematch } from "./rematch";

/**
 * D-597: the re-match of sent answers recorded before the match fix. Dry run and apply change the same rows, a
 * person's decision is never changed, and the revert puts every row back as it was.
 */

function seed() {
  const db = openDb(":memory:");
  const entry = db.insert(S.content_items).values({ title: "Licenses", content_type: "atomic_answer", content_text_or_reference: "TSI holds licenses.", content_hash: "h", origin: "responsive_export", origin_ref: "R" }).returning().get();
  const row = (question: string, extra: Partial<typeof S.shipped_answers.$inferInsert> = {}) =>
    db
      .insert(S.shipped_answers)
      .values({ bid_key: `b-${question}`, buyer: "Shelbyville", shipped_on: "2026-08-01", kind: "question", question, section: "", answer_text: "x", piece_hash: question, source_file: "f", ordinal: 1, content_item_id: entry.content_item_id, match: "newer", match_score: 0.4, ...extra })
      .returning()
      .get();
  return { db, entry, row };
}

const state = (db: Db) => db.select({ id: S.shipped_answers.shipped_answer_id, match: S.shipped_answers.match, content_item_id: S.shipped_answers.content_item_id }).from(S.shipped_answers).all().sort((a, b) => a.id.localeCompare(b.id));

describe("re-match of sent answers (D-597)", () => {
  it("changes only rewordings under another question, the same rows as the dry run, and never a person's decision", () => {
    const { db, row } = seed();
    const right = row("Describe the licenses TSI holds.");
    const wrong = row("Describe the employee benefits package.");
    const decided = row("What is your recruiting process?");
    const same = row("What is your hiring timeline?", { match: "same" });
    db.insert(S.workflow_events).values({ correlation_id: "c", event_type: "content.edited", actor_type: "user", actor_id: "writer.one", metadata: { candidate: `shipped_answer:${decided.shipped_answer_id}` } }).run();

    const plan = planRematch(db);
    expect(plan.change.map((r) => r.shipped_answer_id)).toEqual([wrong.shipped_answer_id]);
    expect(plan.decided.map((r) => r.shipped_answer_id)).toEqual([decided.shipped_answer_id]);
    expect(plan.checked).toBe(3);

    const before = state(db);
    const applied = applyRematch(db, "script.rematch-shipped");
    expect(applied.changed).toBe(plan.change.length);
    const after = new Map(state(db).map((r) => [r.id, r]));
    expect(after.get(wrong.shipped_answer_id)).toMatchObject({ match: "new", content_item_id: null });
    for (const kept of [right, decided, same]) expect(after.get(kept.shipped_answer_id)).toEqual(before.find((r) => r.id === kept.shipped_answer_id));
    expect(planRematch(db).change).toHaveLength(0);

    expect(revertRematch(db, applied.event_id, "script.rematch-shipped")).toEqual({ ok: true, restored: 1, skipped: 0 });
    expect(state(db)).toEqual(before);
    expect(revertRematch(db, applied.event_id, "script.rematch-shipped")).toMatchObject({ ok: false });
  });

  it("reports what each question-match value would remove and how many of a person's updates it would lose", () => {
    const { db, row } = seed();
    const taken = row("Describe the employee benefits package.");
    db.insert(S.workflow_events).values({ correlation_id: "c", event_type: "content.edited", actor_type: "user", actor_id: "writer.one", metadata: { candidate: `shipped_answer:${taken.shipped_answer_id}` } }).run();
    row("List your state licenses.");
    const at = planRematch(db, [0.2, 0.5]).at;
    expect(at).toEqual([
      { threshold: 0.2, removed: 0, updates_lost: 1, updates: 1 },
      { threshold: 0.5, removed: 0, updates_lost: 1, updates: 1 },
    ]);
  });

  it("leaves a row a person decided after the apply as they left it on revert", () => {
    const { db, row } = seed();
    const wrong = row("Describe the employee benefits package.");
    const applied = applyRematch(db, "script.rematch-shipped");
    db.insert(S.workflow_events).values({ correlation_id: "c", event_type: "content.created", actor_type: "user", actor_id: "writer.one", metadata: { candidate: `shipped_answer:${wrong.shipped_answer_id}` } }).run();
    expect(revertRematch(db, applied.event_id, "script.rematch-shipped")).toEqual({ ok: true, restored: 0, skipped: 1 });
    expect(state(db)[0]).toMatchObject({ match: "new", content_item_id: null });
  });
});
