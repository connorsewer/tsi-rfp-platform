import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// R8 (D-188): Conversations' one endpoint, for the person's own conversations only.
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

import type { Principal } from "@/lib/actions/principal";
import { openConversation, startTurn } from "@/lib/ask/store";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { DELETE, GET, PATCH } from "./route";

const me: Principal = { person_id: DEMO_ACTOR_ID, actor_id: DEMO_ACTOR_ID, role: "super_admin", via: "ask", correlation_id: "ask" };
const neil: Principal = { ...me, person_id: "p-neil", actor_id: "neil.brooks" };
const url = (q = "") => `http://localhost/api/ask/conversations${q}`;
const send = (fn: typeof PATCH, method: string, body: unknown, type = "application/json") => fn(new NextRequest(url(), { method, headers: { "content-type": type }, body: JSON.stringify(body) }));
const get = (q: string) => GET(new NextRequest(url(q)));

function open(p: Principal, title: string, rfp_id: string | null = null) {
  const c = openConversation(getDb(), p, { scope: rfp_id ? "rfp" : "across", rfp_id, title });
  if (!c.ok) throw new Error(c.message);
  return c.conversation.conversation_id;
}

describe("/api/ask/conversations", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
  });

  it("lists, searches, renames, pins and deletes the person's own", async () => {
    const db = getDb();
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Route", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const mine = open(me, "Mine", rfp_id);
    open(neil, "Neil's");
    expect(await (await get(`?view=rfp&rfp=${rfp_id}`)).json()).toMatchObject({ ok: true, conversations: [{ conversation_id: mine, rfps: ["Route"] }], more: false });
    expect((await (await get("?view=recent")).json()).conversations.map((c: { title: string }) => c.title)).toEqual(["Mine"]);
    expect((await (await get("?q=mi")).json()).conversations).toHaveLength(1);

    const renamed = await send(PATCH, "PATCH", { id: mine, title: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ ok: true, conversation: { title: "Renamed" } });
    expect(await (await send(PATCH, "PATCH", { id: mine, pinned: true })).json()).toMatchObject({ ok: true, conversation: { pinned_at: expect.any(String) } });
    expect((await (await get("?view=pinned")).json()).conversations).toHaveLength(1);

    const t = startTurn(db, me, { conversation_id: mine, message: [{ type: "text", text: "Hi" }], tier: "fast" });
    if (!("turn_id" in t)) throw new Error("no turn");
    const held = await send(DELETE, "DELETE", { id: mine });
    expect(held.status).toBe(400);
    expect(await held.json()).toMatchObject({ ok: false, message: expect.stringContaining("Ask is still working in it") });
  });

  it("answers anyone else's conversation as missing, and takes only JSON of its shape", async () => {
    const theirs = open(neil, "Theirs");
    const res = await send(PATCH, "PATCH", { id: theirs, title: "Mine now" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, message: expect.stringContaining("isn't one of yours") });
    expect((await send(DELETE, "DELETE", { id: theirs })).status).toBe(404);
    expect((await send(PATCH, "PATCH", { id: theirs, title: "x", pinned: true })).status).toBe(400);
    expect((await send(PATCH, "PATCH", { id: theirs, title: "x" }, "text/plain")).status).toBe(415);
  });

  it("is off while Ask is off", async () => {
    vi.stubEnv("ASK", "");
    expect((await get("?view=recent")).status).toBe(404);
  });
});
