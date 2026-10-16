import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { deleteConversation } from "./conversations";
import { endTurn, historyFor, openConversation, prune, saveStep, startTurn, type Part } from "./store";
import { flagTurn, flagViews, flaggedTurns, labelFlag, NOTE_MAX, openFlagCount, unflagTurn } from "./turn-flags";

// "This was wrong": a person's flag on their own finished turn, read by a super admin, never by a model.

const joanna: Principal = {
  person_id: "p-joanna",
  actor_id: "joanna.neal",
  role: "writer",
  via: "button",
  correlation_id: "ask-flag.joanna.neal",
};
const neil: Principal = {
  ...joanna,
  person_id: "p-neil",
  actor_id: "neil.brooks",
};
const say = (text: string): Part[] => [{ type: "text", text }];

function setup() {
  const db = openDb(":memory:");
  const c = openConversation(db, joanna, {
    scope: "across",
    rfp_id: null,
    title: "Due dates",
  });
  if (!c.ok) throw new Error(c.message);
  const conversation_id = c.conversation.conversation_id;
  const finished = (question: string, answer: string, status: "done" | "failed" = "done") => {
    const t = startTurn(db, joanna, {
      conversation_id,
      message: say(question),
      tier: "reasoning",
      context: { path: "/today" },
    });
    if (!("turn_id" in t)) throw new Error("no turn");
    saveStep(db, t.turn_id, 1, say(answer));
    endTurn(db, t.turn_id, status, status === "failed" ? "Signet stopped" : null);
    return t.turn_id;
  };
  return { db, conversation_id, finished };
}

describe("flagging a turn", () => {
  it("flags the person's own finished turn, keeps the line scrubbed and one line, and shows it back to them alone", () => {
    const s = setup();
    const t = s.finished("When is it due?", "March 3.");
    expect(flagTurn(s.db, joanna, t, "  It's\n  due   March 5.  ")).toEqual({
      ok: true,
      flag: { note: "It's due March 5." },
    });
    expect(flagViews(s.db, joanna, [t])).toEqual({
      [t]: { note: "It's due March 5." },
    });
    expect(flagViews(s.db, neil, [t])).toEqual({});
    expect(flagTurn(s.db, joanna, t, "   ")).toEqual({
      ok: true,
      flag: { note: null },
    });
  });

  it("is a person's own: someone else's turn, a failed turn and a long line are refused", () => {
    const s = setup();
    const done = s.finished("When is it due?", "March 3.");
    const failed = s.finished("And the Q&A?", "", "failed");
    expect(flagTurn(s.db, neil, done, null)).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
    expect(unflagTurn(s.db, neil, done)).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
    expect(flagTurn(s.db, joanna, failed, null)).toMatchObject({
      ok: false,
      code: "invalid_input",
    });
    expect(flagTurn(s.db, joanna, done, "x".repeat(NOTE_MAX + 1))).toMatchObject({ ok: false, code: "invalid_input" });
    expect(flagTurn(s.db, joanna, "no.such.turn", null)).toMatchObject({
      ok: false,
      code: "not_allowed",
    });
    expect(openFlagCount(s.db)).toBe(0);
  });

  it("takes the flag back, and taking back one that isn't there is fine", () => {
    const s = setup();
    const t = s.finished("When is it due?", "March 3.");
    flagTurn(s.db, joanna, t, null);
    expect(unflagTurn(s.db, joanna, t)).toEqual({ ok: true });
    expect(unflagTurn(s.db, joanna, t)).toEqual({ ok: true });
    expect(flagViews(s.db, joanna, [t])).toEqual({});
  });

  it("is never read into the conversation Ask continues from", () => {
    const s = setup();
    const t = s.finished("When is it due?", "March 3.");
    flagTurn(s.db, joanna, t, "ZZ-secret-note");
    expect(JSON.stringify(historyFor(s.db, joanna, s.conversation_id))).not.toContain("ZZ-secret-note");
  });

  it("goes with the turn: deleting the conversation or pruning it takes the flag", () => {
    const s = setup();
    const t = s.finished("When is it due?", "March 3.");
    flagTurn(s.db, joanna, t, null);
    expect(deleteConversation(s.db, joanna, s.conversation_id)).toEqual({
      ok: true,
    });
    expect(s.db.select().from(S.ask_turn_flags).all()).toEqual([]);

    const p = setup();
    const old = p.finished("Old question", "Old answer");
    flagTurn(p.db, joanna, old, null);
    p.db.update(S.ask_turns).set({ started_at: "2020-01-01T00:00:00.000Z" }).where(eq(S.ask_turns.turn_id, old)).run();
    prune(p.db);
    expect(p.db.select().from(S.ask_turn_flags).all()).toEqual([]);
  });
});

describe("the flagged list a super admin reads", () => {
  it("shows what was asked, what Ask said and what the person said, newest first, and counts the unlooked at", () => {
    const s = setup();
    const a = s.finished("When is it due?", "March 3.");
    const b = s.finished("Who owns Plan?", "Neil does.");
    flagTurn(s.db, joanna, a, "It's March 5.", new Date("2026-10-14T10:00:00Z"));
    flagTurn(s.db, joanna, b, null, new Date("2026-10-14T11:00:00Z"));
    const list = flaggedTurns(s.db);
    expect(list.map((t) => t.question)).toEqual(["Who owns Plan?", "When is it due?"]);
    expect(list[1]).toMatchObject({
      answer: "March 3.",
      note: "It's March 5.",
      path: "/today",
      label: null,
      tools: [],
    });
    expect(openFlagCount(s.db)).toBe(2);

    expect(labelFlag(s.db, { actor_id: "sa.admin" }, a, "miss")).toEqual({
      ok: true,
    });
    expect(flaggedTurns(s.db, { open: true }).map((t) => t.question)).toEqual(["Who owns Plan?"]);
    expect(openFlagCount(s.db)).toBe(1);
    expect(labelFlag(s.db, { actor_id: "sa.admin" }, "no.such.turn", "fine")).toMatchObject({ ok: false });
    // The person changing their line puts it back to look at.
    flagTurn(s.db, joanna, a, "Still wrong.");
    expect(flaggedTurns(s.db).find((t) => t.question === "When is it due?")).toMatchObject({ label: null, note: "Still wrong." });
  });
});
