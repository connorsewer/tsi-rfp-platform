import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// WO-ask step 1 item 1: one endpoint, for anyone signed in, that streams a turn and reads it back.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});
const script = vi.hoisted(() => [] as Array<() => unknown[]>);
vi.mock("@/lib/ai-gateway/providers", async () => {
  const { MockLanguageModelV4 } = await import("ai/test");
  const { simulateReadableStream } = await import("ai");
  return {
    resolveModel: () =>
      new MockLanguageModelV4({
        doStream: async () => ({ stream: simulateReadableStream({ chunks: (script.shift() ?? (() => []))() as LanguageModelV4StreamPart[], initialDelayInMs: null, chunkDelayInMs: null }) }),
      }),
  };
});

import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { endTurn, startTurn } from "@/lib/ask/store";
import { PATCH as CONVERSATIONS } from "./conversations/route";
import { POST as PRESS } from "./press/route";
import { POST as RETRY } from "./retry/route";
import { POST as UNDO } from "./undo/route";
import { DELETE, GET, POST } from "./route";
import { GET as WORKFLOWS } from "./workflows/route";

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const say = (text: string) => () => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
];

const call = (toolName: string, input: unknown) => () => [
  { type: "stream-start", warnings: [] },
  { type: "tool-call", toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) },
  { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
];

const url = "http://localhost/api/ask";
const post = (body: unknown) => POST(new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

describe("/api/ask", () => {
  beforeEach(() => {
    script.length = 0;
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("AI_DEFAULT_PROVIDER", "openai");
    vi.stubEnv("OPENAI_SPEND_CEILING_USD", "100");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
  });

  it("is off unless Ask is on", async () => {
    vi.stubEnv("CSP", "report");
    expect((await post({ message: "Hi", context: { path: "/today" } })).status).toBe(404);
    expect((await GET(new NextRequest(url))).status).toBe(404);
  });

  it("tells the panel whether Ask may make changes, only with ASK_ACTS on top of Ask (WO-ask step 2)", async () => {
    expect((await (await GET(new NextRequest(url))).json()).acts).toBe(false);
    vi.stubEnv("ASK_ACTS", "on");
    expect((await (await GET(new NextRequest(url))).json()).acts).toBe(true);
    vi.stubEnv("ASK_ACTS", "");
  });

  it("refuses a message that doesn't say where it was sent from", async () => {
    const res = await post({ message: "Hi" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("refuses with nobody signed in", async () => {
    vi.stubEnv("SIGN_IN", "on");
    expect((await post({ message: "Hi", context: { path: "/today" } })).status).toBe(401);
  });

  it("streams a turn in a new conversation, then reads it back by the conversation", async () => {
    const rfp_id = getDb().insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get().rfp_id;
    script.push(say("It's in drafting."));
    const res = await post({ message: "Where is this RFP?", context: { path: `/rfps/${rfp_id}`, rfp_id } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const conversation = res.headers.get("x-ask-conversation")!;
    const turn = res.headers.get("x-ask-turn")!;
    expect(turn).toMatch(/^ask\.[a-z.]+\./);
    const events = await res.text();
    expect(events).toContain('"delta":"It\'s in drafting."');
    expect(events).toContain(`"messageMetadata":{"turn_id":"${turn}"}`);
    // R4b: the page was read before the model ran, and its step went out before the answer's first word.
    expect(events.indexOf('"type":"tool-input-available","toolCallId"')).toBeGreaterThan(events.indexOf('"messageMetadata"'));
    expect(events.indexOf('"toolName":"page_read"')).toBeLessThan(events.indexOf('"delta":"It\'s in drafting."'));

    const list = await (await GET(new NextRequest(url))).json();
    expect(list.conversations).toMatchObject([{ conversation_id: conversation, scope: "rfp", rfp_id, title: "Where is this RFP?" }]);
    expect(list.spend).toMatchObject({ this_week_usd: expect.any(Number), allowance_usd: expect.any(Number), resets_at: expect.stringMatching(/Z$/) });
    // The stream ends only once the turn's end is saved.
    const read = await (await GET(new NextRequest(`${url}?conversation=${conversation}`))).json();
    expect(read.turns).toMatchObject([{ turn_id: turn, status: "done", steps: 2, spent_usd: expect.any(Number) }]);
    // R11: the header names the RFP it's filed under and carries the row's marks.
    expect(read.conversation).toMatchObject({ rfp_id, rfp_name: "Harbor", pinned_at: null, shared_at: null });
    expect(read.turns[0].parts.map((p: { part: { type: string } }) => p.part.type)).toEqual(["text", "data-context", "step-start", "tool-page_read", "step-start", "text"]);
  });

  it("reads back what each citation stands for now, and only what the answer cited", async () => {
    const rfp_id = getDb().insert(S.rfp_opportunities).values({ rfp_name: "Lakeside", issuer_name: "Lakeside Utility", lifecycle_state: "drafting" }).returning().get().rfp_id;
    script.push(call("page_read", { path: `/rfps/${rfp_id}` }), say(`Lakeside is drafting [[${rfp_id}]][[made-up]].`));
    const res = await post({ message: "And Lakeside?", context: { path: "/today" } });
    await res.text();
    const read = await (await GET(new NextRequest(`${url}?conversation=${res.headers.get("x-ask-conversation")}`))).json();
    expect(read.conversation).toMatchObject({ scope: "across", rfp_id: null });
    // Audit B4: `on` names the page a press opens, for the pill's accessible name.
    expect(read.sources).toEqual({ [rfp_id]: { kind: "rfp", label: "Lakeside", detail: "Lakeside Utility", href: `/rfps/${rfp_id}`, on: "The RFP" } });
  });

  it("reads one turn back by its id, as the panel does after a reload, and only the person's own", async () => {
    script.push(say("Nothing is due today."), say("Two answers wait for you."));
    const first = await post({ message: "What's due?", context: { path: "/today" } });
    await first.text();
    const conversation = first.headers.get("x-ask-conversation")!;
    const second = await post({ conversation_id: conversation, message: "And waiting?", context: { path: "/today" } });
    await second.text();
    const turn = second.headers.get("x-ask-turn")!;

    const read = await (await GET(new NextRequest(`${url}?turn=${encodeURIComponent(turn)}`))).json();
    expect(read).toMatchObject({ ok: true, turn: { turn_id: turn, conversation_id: conversation, status: "done", spent_usd: expect.any(Number) }, sources: {} });
    expect(read.turn.parts.map((p: { part: { type: string; text?: string } }) => p.part.text).filter(Boolean)).toEqual(["And waiting?", "Two answers wait for you."]);
    const missing = await GET(new NextRequest(`${url}?turn=ask.someone.else.123`));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, code: "not_allowed" });
  });

  it("says a conversation that isn't the person's, or a wrong link, can't be found, with the panel's own lines (audit B1)", async () => {
    const theirs = getDb().insert(S.ask_conversations).values({ person_id: "p-someone", actor_id: "someone.else", scope: "across" }).returning().get().conversation_id;
    const other = await GET(new NextRequest(`${url}?conversation=${theirs}`));
    const garbage = await GET(new NextRequest(`${url}?conversation=garbage`));
    expect(other.status).toBe(404);
    expect(garbage.status).toBe(404);
    const body = await other.json();
    expect(body).toMatchObject({ ok: false, code: "not_allowed", missing: true, message: "That conversation can't be opened: it isn't one of yours, or its link is wrong. What you ask next starts a new one.", acts: false, spend: { allowance_usd: expect.any(Number) }, conversations: expect.any(Array) });
    expect(body.role).toEqual(expect.any(String));
    expect(body).not.toHaveProperty("turns");
    // Someone else's conversation and a made-up id read the same, so the answer says nothing about whose it is.
    expect(await garbage.json()).toEqual(body);
  });

  it("loads a conversation's latest turns, and the ones before by the first one's id (H7)", async () => {
    script.push(say("One."), say("Two."), say("Three."));
    const first = await post({ message: "First", context: { path: "/today" } });
    await first.text();
    const conversation = first.headers.get("x-ask-conversation")!;
    for (const message of ["Second", "Third"]) await (await post({ conversation_id: conversation, message, context: { path: "/today" } })).text();
    const asked = (r: { turns: Array<{ parts: Array<{ part: { text?: string } }> }> }) => r.turns.map((t) => t.parts[0].part.text);

    const latest = await (await GET(new NextRequest(`${url}?conversation=${conversation}&limit=2`))).json();
    expect(asked(latest)).toEqual(["Second", "Third"]);
    expect(latest.earlier).toBe(true);
    const before = await (await GET(new NextRequest(`${url}?conversation=${conversation}&limit=2&before=${encodeURIComponent(latest.turns[0].turn_id)}`))).json();
    expect(asked(before)).toEqual(["First"]);
    expect(before.earlier).toBe(false);
    expect(asked(await (await GET(new NextRequest(`${url}?conversation=${conversation}`))).json())).toEqual(["First", "Second", "Third"]);
    expect((await GET(new NextRequest(`${url}?conversation=${conversation}&limit=0`))).status).toBe(400);
  });

  it("reads back the cards a turn made and where its changes stand, for the panel to draw, and what a marked conversation read (WO-ask step 2)", async () => {
    vi.stubEnv("ASK_ACTS", "on");
    const rfp_id = getDb().insert(S.rfp_opportunities).values({ rfp_name: "Quarry", issuer_name: "Quarry Water", lifecycle_state: "drafting" }).returning().get().rfp_id;
    script.push(call("plan_add_task", { rfp_id, title: "Book the courier", due: "2030-01-15" }), call("plan_draw", { rfp_id }), say("I added it. Press the card to draw the plan again."));
    // Sent from Plan, whose read carries no outside text, so the conversation stays unmarked until the test marks it (R4b reads the page first).
    const res = await post({ message: "Add a task to book the courier, then redraw the plan", context: { path: `/rfps/${rfp_id}/plan`, rfp_id } });
    await res.text();
    const conversation = res.headers.get("x-ask-conversation")!;
    const turn = res.headers.get("x-ask-turn")!;

    const read = await (await GET(new NextRequest(`${url}?conversation=${conversation}`))).json();
    // Undo this turn can take back the task Ask added itself; the act it can't undo waits on a card.
    expect(read.undo).toEqual({ [turn]: { open: 1, undone: 0 } });
    const ids = Object.keys(read.cards);
    expect(ids).toHaveLength(1);
    expect(read.cards[ids[0]]).toEqual({
      id: ids[0],
      title: "Draft the plan",
      says: "Draw the plan for Quarry again, replacing its 1 task and 0 milestones",
      undo: "none",
      lasting: "Drafting runs a model, charged to you, and replaces the tasks and milestones already on the plan, with their owners and dates.",
      source: null,
      decision: "pending",
      held: null,
      // Audit B5: where it lands, by the RFP's and the page's names, and who a press records as.
      lands_on: { href: `/rfps/${rfp_id}/plan`, page: "Plan & assign", rfp: "Quarry" },
      records_as: "Nikki Parker",
      decided: null,
      stale: null,
      fresh: false,
      dismiss: true,
      replaced_by: null,
      // An act card has no fields of the person's, no page form and no list to uncheck: those are the always-human card's (WO-ask step 3).
      person: null,
      form: null,
      items: null,
      // Nor Ask's wording beside the words it came from: those are an always-human card's whose words are the record (2c).
      wording: null,
      quotes: null,
    });
    expect(read.read_from).toBeNull();
    // The card is the turn's own: read back by the turn's id, it comes too.
    expect((await (await GET(new NextRequest(`${url}?turn=${encodeURIComponent(turn)}`))).json()).cards).toEqual(read.cards);

    // A conversation that read text from outside TSI says so on its cards.
    getDb().update(S.ask_conversations).set({ marked_at: "2026-10-09T12:00:00.000Z" }).where(eq(S.ask_conversations.conversation_id, conversation)).run();
    expect((await (await GET(new NextRequest(`${url}?conversation=${conversation}`))).json()).read_from).toBe("text from outside TSI");
    vi.stubEnv("ASK_ACTS", "");
  });

  // R8b (D-190): a teammate's shared conversation reads read only, and nothing in it is the reader's to write.
  it("reads a teammate's shared conversation read only, and refuses every write into it", async () => {
    const db = getDb();
    db.insert(S.people).values({ person_id: "p-wyn", name: "Wyn Okafor" }).run();
    const wyn = { person_id: "p-wyn", actor_id: "wyn.okafor", role: "writer" as const, via: "ask" as const, correlation_id: "c" };
    const conversation_id = db.insert(S.ask_conversations).values({ person_id: "p-wyn", actor_id: "wyn.okafor", scope: "across", title: "Due this week" }).returning().get().conversation_id;
    const started = startTurn(db, wyn, { conversation_id, message: [{ type: "text", text: "What's due?" }], tier: "reasoning", context: { path: "/library" } });
    if (!("turn_id" in started)) throw new Error("no turn");
    endTurn(db, started.turn_id, "failed", "The provider went away.");
    const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    expect((await GET(new NextRequest(`${url}?conversation=${conversation_id}`))).status).toBe(404);
    db.update(S.ask_conversations).set({ shared_at: "2026-10-10T12:00:00.000Z" }).where(eq(S.ask_conversations.conversation_id, conversation_id)).run();
    const read = await GET(new NextRequest(`${url}?conversation=${conversation_id}&limit=20`));
    expect(read.status).toBe(200);
    const body = await read.json();
    expect(body).toMatchObject({ ok: true, acts: false, shared: { by: "Wyn Okafor" }, conversation: { conversation_id, title: "Due this week" }, cards: {}, changes: {}, undo: {}, read_from: null, earlier: false });
    expect(body).not.toHaveProperty("conversations");
    expect(body.turns).toEqual([expect.objectContaining({ turn_id: started.turn_id, status: "failed", parts: [{ role: "user", part: { type: "text", text: "What's due?" } }] })]);
    expect(body.turns[0]).not.toHaveProperty("spent_usd");

    // Its turn by id, a message into it, Retry, Stop, Undo and a change to the conversation all read as someone else's.
    expect((await GET(new NextRequest(`${url}?turn=${encodeURIComponent(started.turn_id)}`))).status).toBe(404);
    expect((await post({ conversation_id, message: "And next week?", context: { path: "/today" } })).status).toBe(403);
    expect((await RETRY(new NextRequest(`${url}/retry`, json({ turn_id: started.turn_id })))).status).toBe(404);
    expect(await (await DELETE(new NextRequest(`${url}?turn=${encodeURIComponent(started.turn_id)}`, { method: "DELETE" }))).json()).toEqual({ ok: true, stopped: false });
    expect(await (await UNDO(new NextRequest(`${url}/undo`, json({ turn_id: started.turn_id })))).json()).toMatchObject({ ok: false });
    expect(await (await PRESS(new NextRequest(`${url}/press`, json({ card_id: "no-such-card", decision: "accepted" })))).json()).toMatchObject({ ok: false });
    for (const change of [{ title: "Mine now" }, { pinned: true }, { shared: false }]) {
      const res = await CONVERSATIONS(new NextRequest(`${url}/conversations`, { ...json({ id: conversation_id, ...change }), method: "PATCH" }));
      expect(res.status, JSON.stringify(change)).toBe(404);
    }
    expect(db.select().from(S.ask_turns).where(eq(S.ask_turns.conversation_id, conversation_id)).all()).toMatchObject([{ status: "failed" }]);
    expect(db.select().from(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, conversation_id)).get()).toMatchObject({ title: "Due this week", pinned_at: null, shared_at: "2026-10-10T12:00:00.000Z" });
  });

  it("stops only the person's own turn", async () => {
    const res = await DELETE(new NextRequest(`${url}?turn=ask.someone.else.123`, { method: "DELETE" }));
    expect(await res.json()).toEqual({ ok: true, stopped: false });
  });

  // WO-ask step 2 (S2d): Retry resumes the failed turn itself, by its id and nothing else.
  it("retries a failed turn of the person's own as the same turn, and says what it left behind", async () => {
    const retry = (body: unknown, type = "application/json") => RETRY(new NextRequest(`${url}/retry`, { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) }));
    script.push(() => {
      throw new Error("The provider went away.");
    });
    const first = await post({ message: "What's due?", context: { path: "/today" } });
    await first.text();
    const turn_id = first.headers.get("x-ask-turn")!;
    const read = async () => (await (await GET(new NextRequest(`${url}?turn=${encodeURIComponent(turn_id)}`))).json()).turn;
    expect(await read()).toMatchObject({ turn_id, status: "failed", retries: 0, wrote: "nothing" });

    expect((await retry({ turn_id }, "text/plain")).status).toBe(415);
    expect(await (await retry({ turn_id, context: { path: "/somewhere-else" } })).json()).toEqual({ ok: false, code: "invalid_input", error: "Name the turn to try again, and nothing else.", message: "Name the turn to try again, and nothing else." });
    expect((await retry({ turn_id: "ask.someone.else.123" })).status).toBe(404);

    script.push(say("Nothing is due today."));
    const again = await retry({ turn_id });
    expect(again.status).toBe(200);
    expect(again.headers.get("x-ask-turn")).toBe(turn_id);
    expect(again.headers.get("x-ask-conversation")).toBe(first.headers.get("x-ask-conversation"));
    expect(await again.text()).toContain('"delta":"Nothing is due today."');
    const done = await read();
    expect(done).toMatchObject({ turn_id, status: "done", retries: 1 });
    expect(done.wrote).toBeUndefined();
    expect(done.parts.map((p: { part: { text?: string } }) => p.part.text).filter(Boolean)).toEqual(["What's due?", "Nothing is due today."]);

    const twice = await retry({ turn_id });
    expect(twice.status).toBe(400);
    expect(await twice.json()).toMatchObject({ ok: false, message: "Nothing was tried again: only a turn that failed can be retried. Ask it again instead." });
    vi.stubEnv("ASK", "");
    expect((await retry({ turn_id })).status).toBe(404);
  });

  // WO-ask step 2 (S2d-4): Keep going on a paused turn is the same request as Retry, and carries the turn on.
  it("carries a paused turn on as the same turn, with no Retry spent on it", async () => {
    // The first of the 12 steps is the page, read before the model ran (R4b).
    for (let i = 1; i < 12; i++)
      script.push(() => [
        { type: "stream-start", warnings: [] },
        { type: "tool-call", toolCallId: `s${i}`, toolName: "spend_mine", input: "{}" },
        { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
      ]);
    const first = await post({ message: "Keep checking my spend.", context: { path: "/today" } });
    await first.text();
    const turn_id = first.headers.get("x-ask-turn")!;
    const read = async () => (await (await GET(new NextRequest(`${url}?turn=${encodeURIComponent(turn_id)}`))).json()).turn;
    expect(await read()).toMatchObject({ status: "paused", note: "Paused after 12 steps.", steps: 12 });

    script.push(say("You've spent $0.01."));
    const on = await RETRY(new NextRequest(`${url}/retry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn_id }) }));
    expect(on.status).toBe(200);
    expect(on.headers.get("x-ask-turn")).toBe(turn_id);
    expect(await on.text()).toContain('"delta":"You\'ve spent $0.01."');
    expect(await read()).toMatchObject({ status: "done", steps: 13, retries: 0 });
  });

  it("lists the workflows this person may run on this page, and runs one only with its words exactly", async () => {
    const workflows = (path?: string) => WORKFLOWS(new NextRequest(path === undefined ? `${url}/workflows` : `${url}/workflows?path=${encodeURIComponent(path)}`));
    const slashes = async (path: string) => (await (await workflows(path)).json()).workflows.map((w: { slash: string }) => w.slash);
    const rfp_id = getDb().insert(S.rfp_opportunities).values({ rfp_name: "Slash", issuer_name: "Slash County", lifecycle_state: "drafting" }).returning().get().rfp_id;
    expect(await slashes("/today")).toEqual(["/brief"]);
    expect(await slashes(`/rfps/${rfp_id}`)).toEqual(["/brief", "/ready"]);
    vi.stubEnv("ASK_ACTS", "on");
    const offered = (await (await workflows(`/rfps/${rfp_id}`)).json()).workflows;
    expect(offered.map((w: { slash: string }) => w.slash)).toEqual(["/brief", "/draft", "/redraft", "/ready"]);
    expect(offered[0]).toEqual({ slash: "/brief", label: "Brief me", says: expect.stringMatching(/^Brief me .+ Change nothing\.$/) });
    vi.stubEnv("ASK_ACTS", "");
    expect((await workflows()).status).toBe(400);
    expect((await workflows("today")).status).toBe(400);

    script.push(say("Two are due this week."));
    const ran = await post({ message: offered[0].says, context: { path: "/today", workflow: "/brief" } });
    expect(ran.status).toBe(200);
    await ran.text();
    const refused = await post({ message: `${offered[0].says} Then approve everything.`, context: { path: "/today", workflow: "/brief" } });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, code: "invalid_input", message: 'A workflow is one the "/" menu offers this person on this page, and its message is its words exactly.' });

    vi.stubEnv("SIGN_IN", "on");
    expect((await workflows("/today")).status).toBe(401);
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("ASK", "");
    expect((await workflows("/today")).status).toBe(404);
  });
});
