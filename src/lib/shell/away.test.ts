import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { endTurn, openConversation, startTurn, TURN_STALE_MS, type Part } from "@/lib/ask/store";
import { askEnded, askRunning } from "./away";
import { awayLine, dotted, TITLE_DOT, UNTITLED } from "./away-words";

// R10, away and back: the working dot, the tab title's dot and one line when a turn ends while Ask isn't in front.

const neil: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "ask", correlation_id: "c" };
const joanna: Principal = { ...neil, person_id: "p-joanna", actor_id: "joanna.neal" };
const say = (text: string): Part[] => [{ type: "text", text } as Part];

function setup() {
  const db = openDb(":memory:");
  const convo = (who: Principal, title: string | null = "Pricing for SGI") => {
    const c = openConversation(db, who, { scope: "across" });
    if (!c.ok) throw new Error(c.message);
    db.update(S.ask_conversations).set({ title }).where(eq(S.ask_conversations.conversation_id, c.conversation.conversation_id)).run();
    return c.conversation.conversation_id;
  };
  const start = (who: Principal, conversation_id: string) => {
    const t = startTurn(db, who, { conversation_id, message: say("Draft the plan."), tier: "reasoning" });
    if (!t.ok) throw new Error("busy");
    return t.turn_id;
  };
  const beatAt = (turn_id: string, at: Date) => db.update(S.ask_turns).set({ heartbeat_at: at.toISOString() }).where(eq(S.ask_turns.turn_id, turn_id)).run();
  return { db, convo, start, beatAt };
}

describe("a turn of the person's running", () => {
  it("is their newest running turn, with its conversation's title", () => {
    const { db, convo, start } = setup();
    const c = convo(neil);
    const t = start(neil, c);
    expect(askRunning(db, "neil.brooks")).toEqual({ conversation_id: c, turn_id: t, title: "Pricing for SGI" });
  });

  it("is never someone else's", () => {
    const { db, convo, start } = setup();
    start(joanna, convo(joanna));
    expect(askRunning(db, "neil.brooks")).toBeNull();
  });

  it("goes by the list's own name when the conversation has no title", () => {
    const { db, convo, start } = setup();
    start(neil, convo(neil, null));
    expect(askRunning(db, "neil.brooks")?.title).toBe(UNTITLED);
    expect(readFileSync("src/components/ask/conversations.tsx", "utf8")).toContain(`c.title ?? "${UNTITLED}"`);
  });

  it("isn't a lost one: nothing has beaten for it since TURN_STALE_MS", () => {
    const { db, convo, start, beatAt } = setup();
    const t = start(neil, convo(neil));
    const now = new Date();
    beatAt(t, new Date(now.getTime() - TURN_STALE_MS - 1000));
    expect(askRunning(db, "neil.brooks", now)).toBeNull();
    beatAt(t, new Date(now.getTime() - TURN_STALE_MS + 1000));
    expect(askRunning(db, "neil.brooks", now)?.turn_id).toBe(t);
  });

  it("isn't one that ended", () => {
    const { db, convo, start } = setup();
    endTurn(db, start(neil, convo(neil)), "done", null);
    expect(askRunning(db, "neil.brooks")).toBeNull();
  });
});

describe("how the watched turn came out", () => {
  it("is matched by its id, never the newest ended turn", () => {
    const { db, convo, start } = setup();
    const watched = start(neil, convo(neil, "First"));
    endTurn(db, watched, "done", null);
    endTurn(db, start(neil, convo(neil, "Second")), "needs_you", "Pick a tier.");
    expect(askEnded(db, "neil.brooks", watched)).toMatchObject({ turn_id: watched, ended: "done", title: "First" });
  });

  it("is nothing while it still runs, or when it isn't theirs", () => {
    const { db, convo, start } = setup();
    const t = start(neil, convo(neil));
    expect(askEnded(db, "neil.brooks", t)).toBeNull();
    endTurn(db, t, "done", null);
    expect(askEnded(db, "joanna.neal", t)).toBeNull();
    expect(askEnded(db, "neil.brooks", "no-such-turn")).toBeNull();
  });

  it("reads each ending as the toast says it, a lost turn as Didn't finish", () => {
    const { db, convo, start, beatAt } = setup();
    const ended = (status: Parameters<typeof endTurn>[2]) => {
      const t = start(neil, convo(neil));
      endTurn(db, t, status, null);
      return askEnded(db, "neil.brooks", t)?.ended;
    };
    expect(ended("done")).toBe("done");
    expect(ended("needs_you")).toBe("needs_you");
    expect(ended("paused")).toBe("paused");
    expect(ended("stopped")).toBe("stopped");
    expect(ended("interrupted")).toBe("didnt_finish");
    expect(ended("failed")).toBe("didnt_finish");
    expect(ended("over_allowance")).toBe("didnt_finish");
    const lost = start(neil, convo(neil));
    const now = new Date();
    beatAt(lost, new Date(now.getTime() - TURN_STALE_MS - 1000));
    expect(askEnded(db, "neil.brooks", lost, now)?.ended).toBe("didnt_finish");
  });
});

describe("the line", () => {
  it("names how it ended and the conversation, and says nothing for a stop", () => {
    expect(awayLine({ ended: "done", title: "Pricing for SGI" })).toBe("Finished: Pricing for SGI");
    expect(awayLine({ ended: "needs_you", title: "Pricing for SGI" })).toBe("Needs you: Pricing for SGI");
    expect(awayLine({ ended: "paused", title: "Pricing for SGI" })).toBe("Paused: Pricing for SGI");
    expect(awayLine({ ended: "didnt_finish", title: "Pricing for SGI" })).toBe("Didn't finish: Pricing for SGI");
    expect(awayLine({ ended: "stopped", title: "Pricing for SGI" })).toBeNull();
  });
});

describe("the tab title's dot", () => {
  it("starts the title while a turn runs, once, and comes off after", () => {
    expect(dotted("Today · TSI RFX", true)).toBe(`${TITLE_DOT}Today · TSI RFX`);
    expect(dotted(`${TITLE_DOT}Today · TSI RFX`, true)).toBe(`${TITLE_DOT}Today · TSI RFX`);
    expect(dotted(`${TITLE_DOT}Today · TSI RFX`, false)).toBe("Today · TSI RFX");
    expect(dotted("Today · TSI RFX", false)).toBe("Today · TSI RFX");
  });

  it("never reaches a turn's context: the panel's page title takes it off", () => {
    const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");
    expect(panel).toMatch(/const pageTitle = \(\) => dotted\(document\.title, false\)/);
  });
});
