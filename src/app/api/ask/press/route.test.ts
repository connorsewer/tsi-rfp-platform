import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";

// WO-ask step 0b (H2): every press comes through one endpoint, for the person at the card.
const jar = vi.hoisted(() => ({ refreshed: [] as string[], checked: [] as string[], cookies: {} as Record<string, string> }));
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
vi.mock("@/lib/draft/check-answer", () => ({ checkInBackground: (_db: unknown, _g: unknown, id: string) => jar.checked.push(id) }));

import { acceptInvite, invite } from "@/lib/auth/accounts";
import { batch, OWNER_DECIDES, propose } from "@/lib/changes/proposed";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { DEMO_ACTOR_ID, SESSION_COOKIE } from "@/lib/shell/actor";
import { ADMIN_COOKIE, adminToken } from "@/lib/shell/admin-gate";
import { cardViews, mintCard } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { PLAN_ACTIONS } from "@/lib/decide/plan-actions";
import { POST } from "./route";

const post = (body: unknown, type = "application/json") =>
  POST(new NextRequest("http://localhost/api/ask/press", { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) }));

function change(proposed_text = "We use role-based access control.") {
  const db = getDb();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Press", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).run();
  const batch_id = propose(db, {
    rfp_id,
    source: "chat",
    actor_id: "joanna.neal",
    proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1, proposed_text }],
  });
  return { rfp_id, card_id: batch(db, batch_id)[0].proposed_change_id };
}

describe("POST /api/ask/press", () => {
  beforeEach(() => {
    jar.refreshed = [];
    jar.checked = [];
    jar.cookies = {};
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });

  it("is off unless Ask may act: Ask on to read is not enough (step 2, staging first)", async () => {
    const { card_id } = change();
    for (const [name, value] of [["ASK", ""], ["ASK_ACTS", ""]] as const) {
      vi.stubEnv(name, value);
      const r = await post({ card_id, decision: "accepted" });
      expect(r.status).toBe(404);
      expect(await r.json()).toMatchObject({ ok: false, code: "not_allowed" });
      expect(getDb().select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, card_id)).get()!.decision).toBe("pending");
      vi.stubEnv(name, "on");
    }
  });

  it("takes JSON only, naming the card and the decision", async () => {
    expect((await post("card_id=x&decision=accepted", "application/x-www-form-urlencoded")).status).toBe(415);
    const bad = await post({ card_id: "x", decision: "maybe" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, code: "invalid_input" });
    // The version a text change was read against is a whole number, when it comes.
    expect((await post({ card_id: "x", decision: "accepted", seen_version: "2" })).status).toBe(400);
    expect((await post({ card_id: "x", decision: "accepted", seen_version: 1.5 })).status).toBe(400);
  });

  it("refuses a request with nobody signed in, in the one shape", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const r = await post({ card_id: change().card_id, decision: "accepted" });
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ ok: false, code: "signed_out" });
  });

  it("presses for the person, via Ask, refreshes the RFP and checks the new version", async () => {
    const { rfp_id, card_id } = change();
    const r = await post({ card_id, decision: "accepted", edits: { text: "We use role-based access control (RBAC)." } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, version: 2 });
    expect(jar.refreshed).toEqual([`/rfps/${rfp_id}`]);
    expect(jar.checked).toHaveLength(1);
    const accepted = getDb().select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposed_change.accepted")).get();
    expect(accepted?.metadata).toMatchObject({ via: "ask", edited: true });
    const again = await post({ card_id, decision: "accepted" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ ok: false, code: "stale_card" });
  });

  it("names the library entries an accepted answer change touched, so the panel asks where it lives, as Draft › Changes does (S2b)", async () => {
    const db = getDb();
    const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Recovery rates", content_text_or_reference: "We recover 31% of placements in year one.", origin: "responsive_export", content_hash: "rr" }).returning().get();
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Press", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "other", source_label: "5.2" }).returning().get();
    const base = `We recover 31% of placements in year one. [${entry.content_item_id}]`;
    db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: base }).run();
    const card_id = batch(db, propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", batch_id: "turn-5", proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: base, current_version: 1, proposed_text: base.replace("31%", "34%") }] }))[0].proposed_change_id;

    const r = await post({ card_id, decision: "accepted" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, version: 2, touched: [{ content_item_id: entry.content_item_id, title: "Recovery rates" }] });
    // A plain change touches nothing, and says nothing about it.
    expect(await (await post({ card_id: change().card_id, decision: "accepted" })).json()).not.toHaveProperty("touched");
  });

  it("refuses to keep a claim TSI can't make, naming it, with its status (blocked_claim)", async () => {
    const { card_id } = change("We use role-based access control and are HITRUST certified.");
    const r = await post({ card_id, decision: "accepted" });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ ok: false, code: "blocked_claim", message: expect.stringContaining("“HITRUST certified”") });
    expect(getDb().select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, card_id)).get()!.decision).toBe("pending");
  });

  it("refuses a stale card with the sentence the card already shows, and makes a fresh card in its place (audit B5)", async () => {
    const db = getDb();
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Stale", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const nikki: Principal = { person_id: "p-nikki", actor_id: DEMO_ACTOR_ID, role: "super_admin", via: "ask", correlation_id: `ask.${DEMO_ACTOR_ID}.b5` };
    const made = await mintCard(db, PLAN_ACTIONS.plan_draw as unknown as ActionDef, nikki, { rfp_id });
    if (!made.ok) throw new Error(made.message);
    // The plan moves on under the card: a task added on the page.
    expect(await runAction(PLAN_ACTIONS.plan_add_task as unknown as ActionDef, { ...nikki, via: "button", correlation_id: "page-1" }, { rfp_id, title: "Book the courier", due: "2030-01-15" }, { db })).toMatchObject({ ok: true });

    const shown = (await cardViews(db, nikki, [nikki.correlation_id]))[made.card_id];
    expect(shown).toMatchObject({ stale: expect.stringContaining("after this card was made. Make a fresh card"), fresh: true });
    const pressed = await post({ card_id: made.card_id, decision: "accepted" });
    expect(pressed.status).toBe(409);
    expect(await pressed.json()).toMatchObject({ ok: false, code: "moved_on", message: shown.stale });

    const fresh = await post({ card_id: made.card_id, decision: "fresh" });
    expect(fresh.status).toBe(200);
    const body = await fresh.json();
    expect(body).toMatchObject({ ok: true, card_id: expect.any(String), refresh: [] });
    // Nothing on the page changed, so nothing is refreshed.
    expect(jar.refreshed).toEqual([]);
    const now = await cardViews(db, nikki, [nikki.correlation_id]);
    expect(now[made.card_id]).toMatchObject({ decision: "rejected", replaced_by: body.card_id, decided: null });
    expect(now[body.card_id]).toMatchObject({ decision: "pending", stale: null, held: null, says: expect.stringContaining("replacing its 1 task") });
  });

  it("asks for the admin password before a press on a super admin's act (pressGate), and lets it through to the card with it", async () => {
    vi.stubEnv("ADMIN_PASSWORD", "correct horse battery");
    const card = getDb().insert(S.proposed_changes).values({ source: "chat", batch_id: "ask.nikki.parker.t1", target_type: "action", target_id: "plan_set_kickoff_questions", action: "plan_set_kickoff_questions", action_input: { questions: [] }, base_version: 0, base_text: "", current_version: 0, proposed_text: "Change the kick-off questions", created_by: "nikki.parker" }).returning().get();
    const locked = await post({ card_id: card.proposed_change_id, decision: "accepted" });
    expect(locked.status).toBe(403);
    expect(await locked.json()).toMatchObject({ ok: false, code: "super_admin", admin: true });
    // A writer's card asks for no password.
    expect((await post({ card_id: change().card_id, decision: "accepted" })).status).toBe(200);

    // With it, the press reaches the card, which no mintCard sealed: nothing runs.
    jar.cookies[ADMIN_COOKIE] = adminToken("correct horse battery");
    const opened = await post({ card_id: card.proposed_change_id, decision: "accepted" });
    expect(opened.status).toBe(409);
    expect(await opened.json()).toMatchObject({ ok: false, code: "stale_card" });
  });

  it("refuses a writer's press on someone else's library entry in the one shape, with its status (not_allowed)", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const db = getDb();
    const joel = db.insert(S.people).values({ name: "Joel Petersen" }).returning().get();
    const wendy = db.insert(S.people).values({ name: "Wendy Writer", email: "wendy@example.com" }).returning().get();
    const invited = invite(db, { person_id: wendy.person_id, role: "writer", actor_id: "nikki.parker" });
    const signedIn = acceptInvite(db, { token: invited.token!, password: "a long enough password" });
    jar.cookies[SESSION_COOKIE] = signedIn.session!;
    const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Recovery rates", content_text_or_reference: "We recover 31%.", origin: "responsive_export", content_hash: "r", owner_id: joel.person_id }).returning().get();
    const sent = batch(db, propose(db, { rfp_id: null, source: "writer", actor_id: "neil.brooks", proposals: [{ target_type: "content_item", target_id: entry.content_item_id, base_version: 1, base_text: "We recover 31%.", current_version: 1, proposed_text: "We recover 34%." }] }))[0];

    const r = await post({ card_id: sent.proposed_change_id, decision: "accepted" });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ ok: false, code: "not_allowed", error: OWNER_DECIDES, message: OWNER_DECIDES });
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry.content_item_id)).get()!.version).toBe(1);
  });
});
