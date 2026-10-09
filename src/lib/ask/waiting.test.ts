import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { endTurn, openConversation, startTurn, type Part } from "./store";
import { askWaiting } from "./waiting";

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

describe("whether Ask waits on the person", () => {
  it("doesn't, with nothing in Ask", () => {
    expect(askWaiting(setup().db, "neil.brooks")).toBe(false);
  });

  it("does while a conversation's latest turn stopped with Needs you, and not once a later turn answers it", () => {
    const { db, convo, turn } = setup();
    const c = convo(neil);
    turn(neil, c, "needs_you");
    expect(askWaiting(db, "neil.brooks")).toBe(true);
    expect(askWaiting(db, "joanna.neal")).toBe(false);
    turn(neil, c, "done");
    expect(askWaiting(db, "neil.brooks")).toBe(false);
  });

  it("does while a card of theirs waits to be pressed, and not for someone else's or a decided one", () => {
    const { db, card } = setup();
    card(joanna);
    card(neil, "accepted");
    expect(askWaiting(db, "neil.brooks")).toBe(false);
    expect(askWaiting(db, "joanna.neal")).toBe(true);
  });

  it("does while new answer words a turn proposed wait (S2b), and not for the Writer's own proposals", () => {
    const { db, card } = setup();
    db.insert(S.proposed_changes)
      .values({ source: "notes", batch_id: "drafting-batch-1", target_type: "response_item", target_id: "r-1", base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "pending", created_by: "neil.brooks" })
      .run();
    expect(askWaiting(db, "neil.brooks")).toBe(false);
    card(neil, "pending", null);
    expect(askWaiting(db, "neil.brooks")).toBe(true);
  });

  it("stops counting a card once the person asked something else in its conversation", () => {
    const { db, card, turn } = setup();
    const made = card(neil);
    expect(askWaiting(db, "neil.brooks")).toBe(true);
    const conversation_id = db.select({ c: S.ask_turns.conversation_id }).from(S.ask_turns).where(eq(S.ask_turns.turn_id, made)).get()!.c;
    turn(neil, conversation_id, "done");
    expect(askWaiting(db, "neil.brooks")).toBe(false);
  });
});
