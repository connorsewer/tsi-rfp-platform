import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// D-191: the one endpoint for Ask's tables on the person's Insights; only while Ask's tables are on, signed in.
const who = vi.hoisted(() => ({ me: null as null | { personId: string; actorId: string; name: string; email: null; role: "writer" | "viewer" } }));
vi.mock("@/lib/shell/me", () => ({ currentMe: async () => who.me }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { openConversation, startTurn } from "@/lib/ask/store";
import { getDb } from "@/lib/domain/db";
import { DELETE, GET, POST } from "./route";

const url = (q = "") => `http://localhost/api/insights/tables${q}`;
const send = (fn: typeof POST, method: string, body: unknown, type = "application/json") => fn(new NextRequest(url(), { method, headers: { "content-type": type }, body: JSON.stringify(body) }));
const NEIL = { personId: "p-neil", actorId: "neil.brooks", name: "Neil Brooks", email: null, role: "writer" as const };

describe("/api/insights/tables", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_BLOCKS", "on");
    vi.stubEnv("SIGN_IN", "on");
    who.me = NEIL;
  });

  it("isn't there while Ask's tables are off or sign-in is off", async () => {
    for (const [key, value] of [["ASK_BLOCKS", ""], ["SIGN_IN", "off"]] as const) {
      vi.stubEnv(key, value);
      expect((await GET(new NextRequest(url("?turn=t")))).status, key).toBe(404);
      expect((await send(POST, "POST", { turn_id: "t", call: "c" })).status, key).toBe(404);
      expect((await send(DELETE, "DELETE", { table_id: "x" })).status, key).toBe(404);
      vi.stubEnv(key, "on");
    }
  });

  it("asks who is signed in, takes JSON in its one shape, and reads anyone else's turn or table as not there", async () => {
    who.me = null;
    expect((await GET(new NextRequest(url("?turn=t")))).status).toBe(401);
    who.me = NEIL;
    expect((await send(POST, "POST", { turn_id: "t", call: "c" }, "text/plain")).status).toBe(415);
    expect((await send(POST, "POST", { turn_id: "t", call: "c", from: "/today" })).status).toBe(400);

    const nikki = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer" as const, via: "ask" as const, correlation_id: "ask" };
    const c = openConversation(getDb(), nikki, { scope: "across" });
    if (!c.ok) throw new Error(c.message);
    const t = startTurn(getDb(), nikki, { conversation_id: c.conversation.conversation_id, message: [{ type: "text", text: "Hi" }], tier: "fast" });
    if (!("turn_id" in t)) throw new Error("no turn");
    const theirs = await send(POST, "POST", { turn_id: t.turn_id, call: "c" });
    expect(theirs.status).toBe(404);
    expect((await theirs.json()).message).toBe(sentence(REFUSALS.conversation_missing()));
    expect((await GET(new NextRequest(url(`?turn=${t.turn_id}`)))).status).toBe(404);

    who.me = { ...NEIL, personId: "p-nikki", actorId: "nikki.parker" };
    expect(await (await GET(new NextRequest(url(`?turn=${t.turn_id}`)))).json()).toEqual({ ok: true, added: {} });
    const gone = await send(DELETE, "DELETE", { table_id: "nothing" });
    expect(gone.status).toBe(404);
    expect((await gone.json()).message).toBe(sentence(REFUSALS.insight_missing()));
  });
});
