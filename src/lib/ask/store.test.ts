import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { once } from "@/lib/actions/calls";
import type { Principal } from "@/lib/actions/principal";
import { KEY_PREFIX } from "@/lib/agent/keys";
import { SECRET_PREFIX } from "@/lib/agent/routines";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { reviewPath } from "@/lib/review/review-links";
import { deleteRfp } from "@/lib/rfp/delete";
import {
  beat,
  endTurn,
  historyFor,
  INTERRUPTED,
  interruptStale,
  isMarked,
  KEEP_DAYS,
  loadConversation,
  loadTurn,
  openConversation,
  prune,
  restoreLost,
  resumeTurn,
  saveStep,
  scrub,
  startTurn,
  TURN_STALE_MS,
  type LostOutcome,
  type Part,
} from "./store";

// WO-ask step 0b (H4, H7): conversations, turns and parts, saved at every step boundary.

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal" };
const neil: Principal = { ...joanna, person_id: "p-neil", actor_id: "neil.brooks" };
const connor: Principal = { ...joanna, person_id: "p-connor", actor_id: "connor.laughlin", role: "super_admin" };

const say = (text: string): Part[] => [{ type: "text", text }];
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (ms: number) => new Date(Date.parse("2026-10-08T12:00:00.000Z") + ms);

function setup(db: Db = openDb(":memory:")) {
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Store", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const convo = openConversation(db, joanna, { scope: "rfp", rfp_id: rfp.rfp_id });
  if (!convo.ok) throw new Error(convo.message);
  return { db, rfp_id: rfp.rfp_id, conversation_id: convo.conversation.conversation_id };
}

function turn(db: Db, conversation_id: string, text = "What does section 4 ask for?", opts: { now?: Date; replaces_turn_id?: string } = {}) {
  const started = startTurn(db, joanna, { conversation_id, message: say(text), tier: "reasoning", context: { route: "/rfps/x" }, ...opts });
  if (!started.ok) throw new Error(started.message);
  return started.turn_id;
}

const partsOf = (db: Db, turn_id: string) => db.select().from(S.ask_parts).where(eq(S.ask_parts.turn_id, turn_id)).orderBy(S.ask_parts.ordinal).all();
const turnRow = (db: Db, turn_id: string) => db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, turn_id)).get()!;

describe("one turn by its id (step 1 item 1)", () => {
  it("is its owner's only, with what was saved, and reads as interrupted once its process is gone", () => {
    // The panel's reload lands on another process than the one running the turn.
    const file = `${process.env.TMPDIR ?? "/tmp"}/ask-turn-${process.pid}-${Date.now()}.sqlite`;
    const running = openDb(file);
    const { conversation_id } = setup(running);
    const turn_id = turn(running, conversation_id, "Draft 4.2", { now: at(0) });
    saveStep(running, turn_id, 1, say("Reading 4.2."), at(MIN));

    const reload = openDb(file);
    expect(loadTurn(reload, neil, turn_id)).toBeNull();
    expect(loadTurn(reload, joanna, "ask.joanna.neal.nope")).toBeNull();
    const live = loadTurn(reload, joanna, turn_id, { now: at(2 * MIN) })!;
    expect(live).toMatchObject({ turn_id, status: "running", steps: 1 });
    expect(live.parts.map((p) => p.part)).toEqual([...say("Draft 4.2"), ...say("Reading 4.2.")]);
    expect(loadTurn(reload, joanna, turn_id, { now: at(MIN + TURN_STALE_MS + 1) })).toMatchObject({ status: "interrupted", note: INTERRUPTED, steps: 1 });
  });
});

describe("a turn killed mid-step (H4)", () => {
  it("comes back as interrupted, with no half write", () => {
    // Two handles on one file: the site before the update, and the site after it.
    const file = `${process.env.TMPDIR ?? "/tmp"}/ask-store-${process.pid}-${Date.now()}.sqlite`;
    const before = openDb(file);
    const { conversation_id } = setup(before);
    const turn_id = turn(before, conversation_id, "Draft 4.2", { now: at(0) });
    expect(saveStep(before, turn_id, 1, [{ type: "step-start" }, { type: "text", text: "Reading 4.2." }], at(MIN))).toBe("saved");

    // Step 2 fails while it is being written: none of it is kept.
    const unwritable: Part = { type: "data-ask-note", data: { n: BigInt(1) } };
    expect(() => saveStep(before, turn_id, 2, [{ type: "text", text: "Half" }, unwritable], at(2 * MIN))).toThrow();
    expect(turnRow(before, turn_id).steps).toBe(1);
    expect(partsOf(before, turn_id).map((p) => p.step)).toEqual([0, 1, 1]);

    // The update: the old process stops beating, and the new one opens the conversation.
    const after = openDb(file);
    expect(loadConversation(after, joanna, conversation_id, { now: at(2 * MIN) })!.turns[0].status).toBe("running");
    const loaded = loadConversation(after, joanna, conversation_id, { now: at(MIN + TURN_STALE_MS + 1) })!;
    expect(loaded.turns[0]).toMatchObject({ turn_id, status: "interrupted", note: INTERRUPTED, steps: 1 });
    expect(loaded.turns[0].parts.map((p) => p.part)).toEqual([{ type: "text", text: "Draft 4.2" }, { type: "step-start" }, { type: "text", text: "Reading 4.2." }]);

    // The old process, if it is still alive, can't write into a turn that has ended, and never resumes it.
    expect(saveStep(before, turn_id, 2, say("Late"), at(10 * MIN))).toBe("closed");
    expect(beat(before, turn_id)).toBe(false);
    expect(endTurn(before, turn_id, "done")).toBe(false);
    expect(turnRow(after, turn_id)).toMatchObject({ status: "interrupted", steps: 1 });
    expect(partsOf(after, turn_id)).toHaveLength(3);

    // Continue is a new turn, from the person.
    expect(startTurn(after, joanna, { conversation_id, message: say("Continue"), tier: "reasoning" })).toMatchObject({ ok: true });
  });

  it("leaves a turn alone while it beats, and the turns this process is running", () => {
    const { db, conversation_id } = setup();
    const turn_id = turn(db, conversation_id, "Hi", { now: at(0) });
    expect(beat(db, turn_id, at(2 * MIN))).toBe(true);
    expect(interruptStale(db, { now: at(2 * MIN + TURN_STALE_MS - 1), exclude: new Set() })).toBe(0);
    // Quiet, but this process holds it.
    expect(interruptStale(db, { now: at(10 * MIN + TURN_STALE_MS) })).toBe(0);
    expect(interruptStale(db, { now: at(10 * MIN + TURN_STALE_MS), exclude: new Set() })).toBe(1);
    expect(turnRow(db, turn_id).status).toBe("interrupted");
  });
});

describe("saving steps", () => {
  it("saves each step whole, once and in order", () => {
    const { db, conversation_id } = setup();
    const turn_id = turn(db, conversation_id);
    expect(saveStep(db, turn_id, 1, say("One"))).toBe("saved");
    expect(saveStep(db, turn_id, 1, say("One again"))).toBe("already");
    expect(() => saveStep(db, turn_id, 3, say("Three"))).toThrow(/step 2/);
    expect(saveStep(db, turn_id, 2, [{ type: "step-start" }, ...say("Two")])).toBe("saved");
    expect(partsOf(db, turn_id).map((p) => [p.role, p.step, p.ordinal])).toEqual([
      ["user", 0, 0],
      ["assistant", 1, 1],
      ["assistant", 2, 2],
      ["assistant", 2, 3],
    ]);
    expect(endTurn(db, turn_id, "done")).toBe(true);
    expect(turnRow(db, turn_id)).toMatchObject({ status: "done", steps: 2 });
    expect(turnRow(db, turn_id).finished_at).toBeTruthy();
  });

  it("names the turn after the person, as the correlation id of what it does", () => {
    const { db, conversation_id } = setup();
    expect(turn(db, conversation_id)).toMatch(/^ask\.joanna\.neal\.[0-9a-f-]{36}$/);
  });
});

describe("one turn at a time", () => {
  it("refuses a second turn while one runs, here and in the database", () => {
    const { db, conversation_id } = setup();
    const first = turn(db, conversation_id);
    expect(startTurn(db, joanna, { conversation_id, message: say("And?"), tier: "reasoning" })).toMatchObject({ ok: false, code: "busy" });
    // Another process racing past the check still can't add a second running turn.
    expect(() => db.insert(S.ask_turns).values({ turn_id: "ask.joanna.neal.x", conversation_id, ordinal: 9, actor_id: "joanna.neal", tier: "fast" }).run()).toThrow(/UNIQUE/);
    endTurn(db, first, "stopped");
    expect(startTurn(db, joanna, { conversation_id, message: say("And?"), tier: "reasoning" })).toMatchObject({ ok: true, ordinal: 1 });
  });
});

// WO-ask step 2 (S2d): Retry resumes the failed turn itself, claimed in one update.
describe("Retry resumes the failed turn", () => {
  const failed = (db: Db, turn_id: string) => endTurn(db, turn_id, "failed", "The model didn't answer.");

  it("only for its maker, only once it failed, and only while it is the latest", () => {
    const { db, conversation_id } = setup();
    const first = turn(db, conversation_id);
    // Still running: which press started it can't be told, so the sentence names neither.
    expect(resumeTurn(db, joanna, first)).toMatchObject({ ok: false, code: "busy", message: "Nothing was done: Ask is still working on this answer. Wait for it, or stop it." });
    failed(db, first);
    expect(resumeTurn(db, neil, first)).toMatchObject({ ok: false, code: "not_allowed", message: "Nothing was done: that turn isn't one of yours, or it no longer exists. Open the conversation again from Your conversations." });
    expect(resumeTurn(db, joanna, "ask.joanna.neal.nope")).toMatchObject({ ok: false, code: "not_allowed" });

    const claimed = resumeTurn(db, joanna, first, at(MIN));
    expect(claimed).toMatchObject({ ok: true, turn: { turn_id: first, status: "running", retries: 1, note: null, finished_at: null } });
    // A second press, or a new message, finds it running: Retry pressed twice, or Keep going, reads the same.
    expect(resumeTurn(db, joanna, first)).toMatchObject({ ok: false, code: "busy", message: "Nothing was done: Ask is still working on this answer. Wait for it, or stop it." });
    expect(startTurn(db, joanna, { conversation_id, message: say("And?"), tier: "reasoning" })).toMatchObject({ ok: false, code: "busy" });

    endTurn(db, first, "done");
    expect(resumeTurn(db, joanna, first)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was tried again: only a turn that failed can be retried. Ask it again instead." });

    const second = turn(db, conversation_id, "And section 5?");
    failed(db, second);
    expect(resumeTurn(db, joanna, first)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was tried again: only a turn that failed can be retried. Ask it again instead." });
    db.update(S.ask_turns).set({ status: "failed" }).where(eq(S.ask_turns.turn_id, first)).run();
    expect(resumeTurn(db, joanna, first)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was tried again: the conversation has moved on since. Ask it again." });
    expect(resumeTurn(db, joanna, second)).toMatchObject({ ok: true });
  });

  it("three times, then not again", () => {
    const { db, conversation_id } = setup();
    const t = turn(db, conversation_id);
    for (let n = 1; n <= 3; n++) {
      failed(db, t);
      expect(resumeTurn(db, joanna, t)).toMatchObject({ ok: true, turn: { retries: n } });
    }
    failed(db, t);
    expect(resumeTurn(db, joanna, t)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was tried again: Ask has tried this 3 times. Ask it again in your own words." });
    expect(turnRow(db, t)).toMatchObject({ status: "failed", retries: 3 });
  });

  it("puts back the acts of its own whose step was lost, once, as they returned", async () => {
    const { db, conversation_id } = setup();
    const t = turn(db, conversation_id);
    const ran = (toolCallId: string) => ({ ok: true, did: "Add a task", said: "Task added.", undo: "reversed", opens: null, recorded: { turn_id: t, via: "ask", marked: true }, toolCallId });
    // What a tool returned is kept in its act's own call row (`once`'s keep, as Ask's acts keep it).
    const kept = (who: Principal, turn_id: string, toolCallId: string, input: unknown) =>
      once(db, { key: `${turn_id}:${toolCallId}`, action: "plan_add_task", principal: who }, async () => ({ ok: true }), () => ({ input, output: ran(toolCallId) }));
    saveStep(db, t, 1, [{ type: "step-start" }, { type: "tool-plan_add_task", toolCallId: "call-a", state: "output-available", input: {}, output: ran("call-a") } as Part]);
    await kept(joanna, t, "call-a", {});
    await kept(joanna, t, "call-b", { title: "B" });
    // Someone else's call under this turn's id, and this person's under another turn, are never put back.
    await kept(neil, t, "call-c", {});
    await kept(joanna, `${t}x`, "call-d", {});
    // A call kept without what its tool returned has nothing to put back.
    await once(db, { key: `${t}:call-f`, action: "plan_add_task", principal: joanna }, async () => ({ ok: true }));
    failed(db, t);
    expect(restoreLost(db, joanna, t)).toBe(0);
    expect(resumeTurn(db, joanna, t)).toMatchObject({ ok: true });
    expect(isMarked(db, conversation_id)).toBe(false);

    expect(restoreLost(db, joanna, t)).toBe(1);
    const step2 = partsOf(db, t).filter((p) => p.step === 2).map((p) => p.part);
    expect(step2).toEqual([{ type: "step-start" }, { type: "tool-plan_add_task", toolCallId: "call-b", state: "output-available", input: { title: "B" }, output: ran("call-b") }]);
    expect(turnRow(db, t).steps).toBe(2);
    // It ran marked, so the conversation is marked though the read that marked it was lost.
    expect(isMarked(db, conversation_id)).toBe(true);
    expect(restoreLost(db, joanna, t)).toBe(0);
  });

  it("finds a call whose row was lost too by the events its act wrote, and puts back what `lost` says it did", async () => {
    const { db, conversation_id } = setup();
    const t = turn(db, conversation_id);
    const wrote = (who: Principal, toolCallId: string, act = "plan_add_task") =>
      chargeTo(chargeOf({ ...who, turn_id: t, call: { id: `${t}:${toolCallId}`, act } }), () =>
        recordEvent(db, { correlation_id: t, event_type: "task.added", actor_type: "user", actor_id: who.actor_id, metadata: { title: toolCallId } }),
      );
    wrote(joanna, "call-e");
    wrote(joanna, "call-e");
    wrote(joanna, "call-g", "plan_unknown");
    wrote(neil, "call-h");
    // A call with its row is put back from the row, once, whatever its events.
    await once(db, { key: `${t}:call-k`, action: "plan_add_task", principal: joanna }, async () => ({ ok: true }), () => ({ input: { title: "K" }, output: { ok: true, did: "Add a task" } }));
    wrote(joanna, "call-k");
    failed(db, t);
    expect(resumeTurn(db, joanna, t)).toMatchObject({ ok: true });

    const asked: Array<[string, number]> = [];
    const lost: LostOutcome = (act, events) => {
      asked.push([act, events.length]);
      return act === "plan_add_task" ? { ok: true, did: "Add a task", events: events.length } : null;
    };
    expect(restoreLost(db, joanna, t, { lost })).toBe(2);
    expect(asked).toEqual([
      ["plan_add_task", 2],
      ["plan_unknown", 1],
    ]);
    const step1 = partsOf(db, t).filter((p) => p.step === 1).map((p) => p.part);
    expect(step1).toHaveLength(3);
    expect(step1).toEqual(
      expect.arrayContaining([
        { type: "tool-plan_add_task", toolCallId: "call-k", state: "output-available", input: { title: "K" }, output: { ok: true, did: "Add a task" } },
        { type: "tool-plan_add_task", toolCallId: "call-e", state: "output-available", input: {}, output: { ok: true, did: "Add a task", events: 2 } },
      ]),
    );
    expect(restoreLost(db, joanna, t, { lost })).toBe(0);
  });
});

// WO-ask step 2 (S2d-4): Keep going carries a paused turn on, claimed in the same one update as Retry.
describe("Keep going carries a paused turn on", () => {
  const paused = (db: Db, turn_id: string) => endTurn(db, turn_id, "paused", "Paused at $0.50.");

  it("only for its maker, only while it is paused and the latest, with no count and no limit", () => {
    const { db, conversation_id } = setup();
    const t = turn(db, conversation_id);
    paused(db, t);
    expect(resumeTurn(db, neil, t)).toMatchObject({ ok: false, code: "not_allowed" });
    for (let n = 1; n <= 5; n++) {
      expect(resumeTurn(db, joanna, t, at(n * MIN))).toMatchObject({ ok: true, from: "paused", turn: { turn_id: t, status: "running", retries: 0, note: null, finished_at: null } });
      // A second press, or a new message, finds it running.
      expect(resumeTurn(db, joanna, t)).toMatchObject({ ok: false, code: "busy" });
      expect(startTurn(db, joanna, { conversation_id, message: say("And?"), tier: "reasoning" })).toMatchObject({ ok: false, code: "busy" });
      paused(db, t);
    }

    const second = turn(db, conversation_id, "And section 5?");
    paused(db, second);
    expect(resumeTurn(db, joanna, t)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was continued: the conversation moved on since. Ask the question again." });
    expect(turnRow(db, t).status).toBe("paused");
    expect(resumeTurn(db, joanna, second)).toMatchObject({ ok: true, from: "paused" });
    endTurn(db, second, "done");
    // A failed turn is Retry's, with its count; a turn that finished is neither.
    expect(resumeTurn(db, joanna, second)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was tried again: only a turn that failed can be retried. Ask it again instead." });
  });

  // Another press, or the turn's own end, changes its row between this press's read and its claim.
  const racedTo = (db: Db, turn_id: string, status: "running" | "stopped"): Db => {
    let raced = false;
    return new Proxy(db, {
      get: (target, key) => {
        if (key !== "update" || raced) return Reflect.get(target, key);
        raced = true;
        target.update(S.ask_turns).set({ status }).where(eq(S.ask_turns.turn_id, turn_id)).run();
        return target.update.bind(target);
      },
    });
  };

  it("says another press is already carrying it on, or that it isn't paused, when its row changed under the press", () => {
    const { db, conversation_id } = setup();
    const t = turn(db, conversation_id);
    paused(db, t);
    expect(resumeTurn(racedTo(db, t, "running"), joanna, t)).toMatchObject({ ok: false, code: "busy", message: "Nothing was continued: Ask is already carrying this on. Wait for its answer." });
    endTurn(db, t, "paused", "Paused at $0.50.");
    expect(resumeTurn(racedTo(db, t, "stopped"), joanna, t)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was continued: that answer isn't paused. Ask again from the box." });
  });

  it("leaves a pause alone however long it waits: the sweep takes only running turns", () => {
    const { db, conversation_id } = setup();
    const t = turn(db, conversation_id, "Hi", { now: at(0) });
    endTurn(db, t, "paused", "Paused after 12 steps.", at(MIN));
    expect(interruptStale(db, { now: at(30 * DAY), exclude: new Set() })).toBe(0);
    expect(loadTurn(db, joanna, t, { now: at(30 * DAY) })).toMatchObject({ status: "paused", note: "Paused after 12 steps." });
    expect(resumeTurn(db, joanna, t, at(30 * DAY))).toMatchObject({ ok: true, from: "paused" });
  });
});

describe("only the owner reads a conversation", () => {
  it("hides it from everyone else, a super admin included", () => {
    const { db, conversation_id } = setup();
    turn(db, conversation_id);
    for (const other of [neil, connor]) {
      expect(loadConversation(db, other, conversation_id)).toBeNull();
      expect(historyFor(db, other, conversation_id)).toBeNull();
      expect(startTurn(db, other, { conversation_id, message: say("Mine now"), tier: "fast" })).toMatchObject({ ok: false, code: "not_allowed" });
    }
    expect(loadConversation(db, joanna, conversation_id)?.turns).toHaveLength(1);
  });

  it("files a conversation under an RFP only when it names one that exists", () => {
    const db = openDb(":memory:");
    expect(openConversation(db, joanna, { scope: "rfp" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(openConversation(db, joanna, { scope: "rfp", rfp_id: "nope" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(openConversation(db, joanna, { scope: "across", rfp_id: "x" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(openConversation(db, joanna, { scope: "library" })).toMatchObject({ ok: true, conversation: { scope: "library", rfp_id: null, actor_id: "joanna.neal" } });
  });
});

describe("scrubbing (H4)", () => {
  const token = "Q3n8yJ0pXr1tVb7wZk2mLh5sDf9gAa4cEe6uIo0yTq";
  const secrets = [reviewPath(token), `/welcome/${token}`, `${KEY_PREFIX}${token}`, `${SECRET_PREFIX}${token}`, `sk-proj-${token}`];

  it("takes review links, invites and keys out of every saved part", () => {
    const { db, conversation_id } = setup();
    const turn_id = turn(db, conversation_id, `Send https://tsi.example${secrets[0]} to the expert, and use ${secrets[2]}`);
    saveStep(db, turn_id, 1, [
      { type: "tool-read_reviews", toolCallId: "c1", state: "output-available", input: { q: secrets[1] }, output: { links: [secrets[0]], hook: { secret: secrets[3], note: `key ${secrets[4]}` } } },
      { type: "text", text: "Done. The link is at /r/ on the page." },
    ]);
    const stored = JSON.stringify(partsOf(db, turn_id).map((p) => p.part));
    expect(stored).not.toContain(token);
    expect(stored).toContain("https://tsi.example/r/[link removed]");
    expect(stored).toContain("/welcome/[link removed]");
    expect(stored).toContain("[key removed]");
    expect(stored).toContain("The link is at /r/ on the page.");
  });

  it("keeps everything else as it was", () => {
    expect(scrub({ a: [1, "rfx_short", "/rfps/abc/draft", null, true], b: "sk-" })).toEqual({ a: [1, "rfx_short", "/rfps/abc/draft", null, true], b: "sk-" });
  });
});

describe("the history comes from the server (H7)", () => {
  it("builds the model's messages from saved turns, without replaced turns or unfinished tool calls", () => {
    const { db, conversation_id } = setup();
    const first = turn(db, conversation_id, "What is due Friday?");
    saveStep(db, first, 1, say("Nothing."));
    endTurn(db, first, "done");
    const edited = turn(db, conversation_id, "What is due Thursday?", { replaces_turn_id: first });
    saveStep(db, edited, 1, [
      { type: "step-start" },
      { type: "tool-list_tasks", toolCallId: "c1", state: "output-available", input: {}, output: { tasks: [] } },
      { type: "tool-list_tasks", toolCallId: "c2", state: "input-available", input: {} },
    ]);
    endTurn(db, edited, "stopped");

    const history = historyFor(db, joanna, conversation_id)!;
    expect(history.map((m) => [m.id, m.role])).toEqual([
      [`${edited}:user`, "user"],
      [`${edited}:assistant`, "assistant"],
    ]);
    expect(history[0].parts).toEqual(say("What is due Thursday?"));
    expect(history[1].parts.map((p) => ("toolCallId" in p ? p.toolCallId : p.type))).toEqual(["step-start", "c1"]);
    // The replaced turn is kept, folded, for the person.
    expect(loadConversation(db, joanna, conversation_id)!.turns.map((t) => t.turn_id)).toEqual([first, edited]);
  });

  it("replaces only a finished turn of the same conversation", () => {
    const { db, conversation_id } = setup();
    const running = turn(db, conversation_id);
    const other = setup(db);
    expect(startTurn(db, joanna, { conversation_id: other.conversation_id, message: say("x"), tier: "fast", replaces_turn_id: running })).toMatchObject({
      ok: false,
      code: "invalid_input",
    });
  });
});

describe("retention (H4)", () => {
  it("keeps turns 90 days unless the conversation is pinned or shared", () => {
    const { db, rfp_id, conversation_id: plain } = setup();
    const open = (patch: Partial<typeof S.ask_conversations.$inferInsert>) => {
      const c = openConversation(db, joanna, { scope: "rfp", rfp_id });
      if (!c.ok) throw new Error(c.message);
      db.update(S.ask_conversations).set(patch).where(eq(S.ask_conversations.conversation_id, c.conversation.conversation_id)).run();
      return c.conversation.conversation_id;
    };
    const pinned = open({ pinned_at: at(0).toISOString() });
    const shared = open({ shared_at: at(0).toISOString() });
    const lonely = open({ created_at: at(0).toISOString() });
    const old = (conversation_id: string) => {
      const id = turn(db, conversation_id, "Old", { now: at(0) });
      saveStep(db, id, 1, say("Old answer"));
      endTurn(db, id, "done");
      return id;
    };
    const gone = old(plain);
    const recent = turn(db, plain, "Recent", { now: at((KEEP_DAYS - 1) * DAY) });
    endTurn(db, recent, "done");
    const keptPinned = old(pinned);
    const keptShared = old(shared);
    db.insert(S.action_calls).values([
      { idempotency_key: "old", action: "a", actor_id: "joanna.neal", correlation_id: gone, created_at: at(0).toISOString() },
      { idempotency_key: "new", action: "a", actor_id: "joanna.neal", correlation_id: recent, created_at: at(KEEP_DAYS * DAY).toISOString() },
    ]).run();

    expect(prune(db, at(KEEP_DAYS * DAY + 1))).toEqual({ turns: 1, conversations: 1, calls: 1 });
    const turns = db.select().from(S.ask_turns).all().map((t) => t.turn_id);
    expect(turns.sort()).toEqual([recent, keptPinned, keptShared].sort());
    expect(partsOf(db, gone)).toEqual([]);
    expect(db.select().from(S.ask_conversations).all().map((c) => c.conversation_id).sort()).toEqual([plain, pinned, shared].sort());
    expect(db.select().from(S.action_calls).all().map((c) => c.idempotency_key)).toEqual(["new"]);
    expect(lonely).toBeTruthy();
  });

  it("never prunes a turn that is running", () => {
    const { db, conversation_id } = setup();
    const running = turn(db, conversation_id, "Long", { now: at(0) });
    expect(prune(db, at(KEEP_DAYS * DAY * 2)).turns).toBe(0);
    expect(turnRow(db, running).status).toBe("running");
  });

  it("goes with its RFP when the RFP is deleted (D-145)", () => {
    const { db, rfp_id, conversation_id } = setup();
    const id = turn(db, conversation_id);
    saveStep(db, id, 1, say("Answer"));
    endTurn(db, id, "done");
    expect(deleteRfp(db, { rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    expect([db.select().from(S.ask_conversations).all(), db.select().from(S.ask_turns).all(), db.select().from(S.ask_parts).all()]).toEqual([[], [], []]);
  });
});
