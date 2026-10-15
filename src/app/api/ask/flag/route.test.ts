import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T>(fn: T) => fn,
}));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { currentMe } from "@/lib/shell/me";
import { getDb } from "@/lib/domain/db";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { flagViews } from "@/lib/ask/turn-flags";
import { DELETE, POST } from "./route";

const url = "http://localhost/api/ask/flag";
const send = (method: "POST" | "DELETE", body: unknown, type = "application/json") => {
  const request = new NextRequest(url, {
    method,
    headers: { "content-type": type },
    body: JSON.stringify(body),
  });
  return method === "POST" ? POST(request) : DELETE(request);
};

describe("/api/ask/flag", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
  });

  async function finished() {
    const me = (await currentMe())!;
    const principal = {
      person_id: me.personId,
      actor_id: me.actorId,
      role: me.role,
      via: "ask" as const,
      correlation_id: `ask.${me.actorId}`,
    };
    const c = openConversation(getDb(), principal, {
      scope: "across",
      rfp_id: null,
      title: "Due dates",
    });
    if (!c.ok) throw new Error(c.message);
    const t = startTurn(getDb(), principal, {
      conversation_id: c.conversation.conversation_id,
      message: [{ type: "text", text: "When?" }],
      tier: "reasoning",
      context: { path: "/today" },
    });
    if (!("turn_id" in t)) throw new Error("no turn");
    endTurn(getDb(), t.turn_id, "done");
    return { principal, turn_id: t.turn_id };
  }

  it("is off unless Ask is on, and takes JSON only", async () => {
    const { turn_id } = await finished();
    vi.stubEnv("CSP", "report");
    expect((await send("POST", { turn_id })).status).toBe(404);
    vi.stubEnv("CSP", "enforce");
    expect((await send("POST", { turn_id }, "text/plain")).status).toBe(415);
    expect((await send("POST", { nope: 1 })).status).toBe(400);
  });

  it("flags with a line and takes the flag back", async () => {
    const { principal, turn_id } = await finished();
    const res = await send("POST", { turn_id, note: "It's March 5." });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      flag: { note: "It's March 5." },
    });
    expect(flagViews(getDb(), principal, [turn_id])).toEqual({
      [turn_id]: { note: "It's March 5." },
    });
    expect((await send("DELETE", { turn_id })).status).toBe(200);
    expect(flagViews(getDb(), principal, [turn_id])).toEqual({});
  });

  it("reads a turn that isn't theirs as missing", async () => {
    expect(await (await send("POST", { turn_id: "ask.someone.else" })).json()).toMatchObject({ ok: false, code: "not_allowed" });
    expect((await send("POST", { turn_id: "ask.someone.else" })).status).toBe(404);
  });

  it("refuses with nobody signed in", async () => {
    vi.stubEnv("SIGN_IN", "on");
    expect((await send("POST", { turn_id: "x" })).status).toBe(401);
  });
});
