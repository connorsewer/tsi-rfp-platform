import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { endTurn, openConversation, startTurn, type Part } from "./store";
import { askWaiting, waitingConversations } from "./waiting";

// Ask UI, Needs you: the top bar's Ask button carries a blue dot while something in Ask waits on the person.

const neil: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "ask", correlation_id: "c" };
const joanna: Principal = { ...neil, person_id: "p-joanna", actor_id: "joanna.neal" };
const say = (text: string): Part[] => [{ type: "text", text } as Part];

function setup() {
  const db = openDb(":memory:");
  const convo = (who: Principal) => {
    const c = openConversation(db, who, { scope: "across" });
    if (!c.ok) throw new Error(c.message);
    return c.conversation.conversation_id;
  };
  const turn = (who: Principal, conversation_id: string, status: "done" | "needs_you") => {
    const t = startTurn(db, who, { conversation_id, message: say("Draft the plan."), tier: "reasoning" });
    if (!t.ok) throw new Error("busy");
    endTurn(db, t.turn_id, status, status === "needs_you" ? "Pick the support tier on Plan & assign." : null);
    return t.turn_id;
  };
  // A card made by a turn of the person's own conversation, as Ask makes one.
  const card = (who: Principal, decision: "pending" | "accepted" = "pending", action: string | null = "plan_assign_task") => {
    const batch_id = turn(who, convo(who), "done");
    db.insert(S.proposed_changes)
      .values({ source: "chat", batch_id, target_type: "action", target_id: "plan_assign_task", base_version: 0, base_text: "", current_version: 0, proposed_text: "Assign 3.2 to Neil", decision, action, created_by: who.actor_id })
      .run();
    return batch_id;
  };
  return { db, convo, turn, card };
}

const conversationOf = (db: ReturnType<typeof openDb>, turn_id: string) => db.select({ c: S.ask_turns.conversation_id }).from(S.ask_turns).where(eq(S.ask_turns.turn_id, turn_id)).get()!.c;

describe("whether Ask waits on the person", () => {
  it("doesn't, with nothing in Ask", () => {
    expect(askWaiting(setup().db, "neil.brooks")).toBeNull();
  });

  it("does while a conversation's latest turn stopped with Needs you, and not once a later turn answers it", () => {
    const { db, convo, turn } = setup();
    const c = convo(neil);
    turn(neil, c, "needs_you");
    expect(askWaiting(db, "neil.brooks")).toBe(c);
    expect(askWaiting(db, "joanna.neal")).toBeNull();
    turn(neil, c, "done");
    expect(askWaiting(db, "neil.brooks")).toBeNull();
  });

  it("does while a card of theirs waits to be pressed, and not for someone else's or a decided one", () => {
    const { db, card } = setup();
    const theirs = card(joanna);
    card(neil, "accepted");
    expect(askWaiting(db, "neil.brooks")).toBeNull();
    expect(askWaiting(db, "joanna.neal")).toBe(conversationOf(db, theirs));
  });

  it("names the conversation whose turn started last, for the button to open (audit B1)", () => {
    const { db, convo, turn, card } = setup();
    const stopped = convo(neil);
    turn(neil, stopped, "needs_you");
    const made = card(neil);
    db.update(S.ask_turns).set({ started_at: "2026-10-09T09:00:00.000Z" }).where(eq(S.ask_turns.conversation_id, stopped)).run();
    db.update(S.ask_turns).set({ started_at: "2026-10-09T10:00:00.000Z" }).where(eq(S.ask_turns.turn_id, made)).run();
    expect(askWaiting(db, "neil.brooks")).toBe(conversationOf(db, made));
    db.update(S.ask_turns).set({ started_at: "2026-10-09T11:00:00.000Z" }).where(eq(S.ask_turns.conversation_id, stopped)).run();
    expect(askWaiting(db, "neil.brooks")).toBe(stopped);
  });

  it("does while new answer words a turn proposed wait (S2b), and not for the Writer's own proposals", () => {
    const { db, card } = setup();
    db.insert(S.proposed_changes)
      .values({ source: "notes", batch_id: "drafting-batch-1", target_type: "response_item", target_id: "r-1", base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "pending", created_by: "neil.brooks" })
      .run();
    expect(askWaiting(db, "neil.brooks")).toBeNull();
    const made = card(neil, "pending", null);
    expect(askWaiting(db, "neil.brooks")).toBe(conversationOf(db, made));
  });

  it("stops counting a card once the person asked something else in its conversation", () => {
    const { db, card, turn } = setup();
    const made = card(neil);
    const conversation_id = conversationOf(db, made);
    expect(askWaiting(db, "neil.brooks")).toBe(conversation_id);
    turn(neil, conversation_id, "done");
    expect(askWaiting(db, "neil.brooks")).toBeNull();
  });
});

describe("waitingConversations (sidebar v2's dots)", () => {
  it("names every conversation that waits on the person, newest first, and the first is askWaiting's", () => {
    const { db, convo, turn, card } = setup();
    const stopped = convo(neil);
    turn(neil, stopped, "needs_you");
    const carded = conversationOf(db, card(neil));
    const answered = convo(neil);
    turn(neil, answered, "needs_you");
    turn(neil, answered, "done");
    const theirs = convo(joanna);
    turn(joanna, theirs, "needs_you");
    const all = waitingConversations(db, "neil.brooks");
    expect(new Set(all)).toEqual(new Set([stopped, carded]));
    expect(all[0]).toBe(askWaiting(db, "neil.brooks"));
  });
});
