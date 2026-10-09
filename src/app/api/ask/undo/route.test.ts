import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";

// WO-ask step 2 (S2c): Undo this turn has one endpoint, for the person whose turn it was.
const jar = vi.hoisted(() => ({ refreshed: [] as string[], cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies[name] ? { value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => jar.refreshed.push(path) }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { acceptInvite, invite } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { DEMO_ACTOR_ID, SESSION_COOKIE } from "@/lib/shell/actor";
import { POST } from "./route";

const post = (body: unknown, type = "application/json") =>
  POST(new NextRequest("http://localhost/api/ask/undo", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) }));

/** A turn of the demo person's (sign-in off) that gave a plan task to Neil. */
async function assigned() {
  const db = getDb();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Undo", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const task = db.insert(S.tasks).values({ rfp_id, task_type: "draft_responses", title: "Draft security answers", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-22T00:00:00.000Z" }).returning().get();
  const neil = db.insert(S.people).values({ name: "Neil Brooks" }).returning().get();
  const me: Principal = { person_id: DEMO_ACTOR_ID, actor_id: DEMO_ACTOR_ID, role: "super_admin", via: "ask", correlation_id: "ask" };
  const opened = openConversation(db, me, { scope: "rfp", rfp_id, title: "Plan" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, me, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Give it to Neil." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  await runAction(REGISTRY.plan_assign_task as unknown as ActionDef, { ...me, correlation_id: started.turn_id, turn_id: started.turn_id }, { rfp_id, task_id: task.task_id, owner_id: neil.person_id }, { db });
  endTurn(db, started.turn_id, "done");
  const owner = () => db.select().from(S.tasks).where(eq(S.tasks.task_id, task.task_id)).get()!.owner_id;
  return { rfp_id, turn_id: started.turn_id, owner, neil: neil.person_id };
}

describe("POST /api/ask/undo", () => {
  beforeEach(() => {
    jar.refreshed = [];
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });

  it("is off unless Ask is on", async () => {
    const { turn_id, owner, neil } = await assigned();
    vi.stubEnv("ASK", "");
    const r = await post({ turn_id });
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ ok: false, code: "not_allowed" });
    expect(owner()).toBe(neil);
  });

  it("takes back what Ask did with Ask's acts switched off, and refreshes the RFP", async () => {
    const { rfp_id, turn_id, owner } = await assigned();
    vi.stubEnv("ASK_ACTS", "");
    const r = await post({ turn_id });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, reversed: ["Assigned “Draft security answers”"], kept: [], undo: { open: 0, undone: 1 } });
    expect(owner()).toBeNull();
    expect(jar.refreshed).toEqual([`/rfps/${rfp_id}`]);

    const again = await post({ turn_id });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
  });

  it("takes JSON only, naming the turn", async () => {
    expect((await post("turn_id=x", "application/x-www-form-urlencoded")).status).toBe(415);
    const bad = await post({});
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, code: "invalid_input", message: "Name the turn to undo." });
  });

  it("refuses nobody signed in, and anyone but the person whose turn it was, in the one shape", async () => {
    const { turn_id, owner, neil } = await assigned();
    vi.stubEnv("SIGN_IN", "on");
    const out = await post({ turn_id });
    expect(out.status).toBe(401);
    expect(await out.json()).toMatchObject({ ok: false, code: "signed_out" });

    const db = getDb();
    const wendy = db.insert(S.people).values({ name: "Wendy Writer", email: "wendy@example.com" }).returning().get();
    const invited = invite(db, { person_id: wendy.person_id, role: "writer", actor_id: "nikki.parker" });
    jar.cookies[SESSION_COOKIE] = acceptInvite(db, { token: invited.token!, password: "a long enough password" }).session!;
    const other = await post({ turn_id });
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ ok: false, code: "not_allowed", error: "Nothing was done: that turn isn't one of yours, or it no longer exists. Open the conversation again from Your conversations.", message: "Nothing was done: that turn isn't one of yours, or it no longer exists. Open the conversation again from Your conversations." });
    expect(owner()).toBe(neil);
  });
});
