import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { checkSiteGate } from "@/lib/shell/site-gate";
import { eq } from "drizzle-orm";
import { invite, setRole, turnOff } from "@/lib/auth/accounts";
import { agentAccessOn, agentForKey, createAgentKey, keyNotes, keyState, lanesProblem, LANES_NEED_SUPER_ADMIN, listAgentKeys, mayRevoke, revokeAgentKey, updateAgentKey } from "./keys";
import { decideRequest, fileRequest, openRequests, requestsFor } from "./requests";
import { agentSpendToday } from "./spend";
import { recordEvent } from "@/lib/domain/events";

const base = { name: "Connor Claude", on_behalf_of: "nikki.parker", lanes: ["propose" as const, "ask" as const], daily_cap_usd: 1, days: 7, created_by: "nikki.parker" };
const aiRun = { task_id: "AI-TASK-009", task_version: "1", kind: "generate" as const, provider: "openai" as const, model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok" as const };

describe("agent keys (D-079)", () => {
  describe("who governs a key", () => {
    it("lets only a super admin grant lanes above read", () => {
      expect(lanesProblem(["propose", "ask"], false)).toBe(LANES_NEED_SUPER_ADMIN);
      expect(lanesProblem(["work"], false)).toBe(LANES_NEED_SUPER_ADMIN);
      expect(lanesProblem([], false)).toBeNull();
      expect(lanesProblem(["read", "nonsense"], false)).toBeNull();
      expect(lanesProblem(["propose", "ask", "work"], true)).toBeNull();
    });

    it("lets a person revoke their own key, and a super admin anyone's", () => {
      const row = { on_behalf_of: "maya.chen", created_by: "maya.chen" };
      expect(mayRevoke(row, { actor_id: "maya.chen", super_admin: false })).toBe(true);
      expect(mayRevoke(row, { actor_id: "joanna.neal", super_admin: false })).toBe(false);
      expect(mayRevoke(row, { actor_id: "nikki.parker", super_admin: true })).toBe(true);
    });

    it("tells a super admin who granted a writer's key its lanes, and which keys act for someone with no sign-in (L3)", () => {
      const { db, maya, actor, made } = withMaya("super_admin");
      db.insert(S.people).values({ name: "Nikki Parker", email: "nikki.parker@tsico.com" }).run();
      // Maya made her own key as a super admin: nothing to say.
      expect(keyNotes(db, listAgentKeys(db)).size).toBe(0);
      // Demoted to writer, she keeps the lanes she gave it, so the row names her.
      setRole(db, { person_id: maya.person_id, role: "writer", actor_id: "nikki.parker" });
      expect(keyNotes(db, listAgentKeys(db)).get(made.row.key_id)).toEqual({ granted_by: "Maya Chen" });
      // Whoever last changed its lanes is the one named.
      updateAgentKey(db, { key_id: made.row.key_id, lanes: ["read", "propose"], actor_id: "nikki.parker" });
      expect(keyNotes(db, listAgentKeys(db)).get(made.row.key_id)?.granted_by).toBe("Nikki Parker");
      // A read-only key needs no note.
      updateAgentKey(db, { key_id: made.row.key_id, lanes: ["read"], actor_id: "nikki.parker" });
      expect(keyNotes(db, listAgentKeys(db)).has(made.row.key_id)).toBe(false);
      // A key for someone with no account stands until it expires or is revoked.
      const old = createAgentKey(db, { ...base, name: "Old Agent", on_behalf_of: "demo.actor", lanes: [], created_by: actor });
      if (!old.ok) throw new Error(old.error);
      expect(keyNotes(db, listAgentKeys(db)).get(old.row.key_id)).toEqual({ no_account: true });
      // Revoked or expired keys get no note.
      revokeAgentKey(db, old.row.key_id, actor);
      expect(keyNotes(db, listAgentKeys(db)).has(old.row.key_id)).toBe(false);
    });

    function withMaya(role: "writer" | "super_admin" = "writer") {
      const db = openDb(":memory:");
      const maya = db.insert(S.people).values({ name: "Maya Chen", email: "maya.chen@tsico.com" }).returning().get();
      invite(db, { person_id: maya.person_id, role, actor_id: "nikki.parker" });
      const actor = db.select().from(S.accounts).where(eq(S.accounts.person_id, maya.person_id)).get()!.actor_id;
      const made = createAgentKey(db, { ...base, on_behalf_of: actor, created_by: actor });
      if (!made.ok) throw new Error(made.error);
      return { db, maya, actor, made };
    }

    it("ends with its person: turning them off revokes it, with the reason on the record", () => {
      const { db, maya, made } = withMaya();
      expect(agentForKey(db, `Bearer ${made.key}`)).not.toBeNull();
      turnOff(db, { person_id: maya.person_id, actor_id: "nikki.parker" });
      expect(agentForKey(db, `Bearer ${made.key}`)).toBeNull();
      expect(listAgentKeys(db)[0]).toMatchObject({ revoked_by: "nikki.parker" });
      const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "agent_key.revoked")).get();
      expect(ev?.metadata).toMatchObject({ reason: "turned off" });
    });

    it("ends when its person becomes a viewer, and not on other role changes", () => {
      const { db, maya, made } = withMaya("writer");
      setRole(db, { person_id: maya.person_id, role: "super_admin", actor_id: "nikki.parker" });
      expect(agentForKey(db, `Bearer ${made.key}`)).not.toBeNull();
      setRole(db, { person_id: maya.person_id, role: "viewer", actor_id: "nikki.parker" });
      expect(agentForKey(db, `Bearer ${made.key}`)).toBeNull();
      expect(keyState(listAgentKeys(db)[0])).toBe("revoked");
    });

    it("is refused at the door when its person can't act, even if nothing revoked it", () => {
      const { db, maya, made } = withMaya();
      db.update(S.accounts).set({ turned_off_at: new Date().toISOString() }).where(eq(S.accounts.person_id, maya.person_id)).run();
      expect(agentForKey(db, `Bearer ${made.key}`)).toBeNull();
      db.update(S.accounts).set({ turned_off_at: null, role: "viewer" }).where(eq(S.accounts.person_id, maya.person_id)).run();
      expect(agentForKey(db, `Bearer ${made.key}`)).toBeNull();
    });
  });

  it("shows a key once, keeps only its hash, and resolves it to the agent", () => {
    const db = openDb(":memory:");
    const made = createAgentKey(db, base);
    if (!made.ok) throw new Error(made.error);
    expect(made.key).toMatch(/^rfx_/);
    expect(made.row.name).toBe("connor-claude");
    expect(JSON.stringify(listAgentKeys(db))).not.toContain(made.key);
    const agent = agentForKey(db, `Bearer ${made.key}`);
    expect(agent).toMatchObject({ name: "connor-claude", actor_id: "agent.connor-claude", on_behalf_of: "nikki.parker", daily_cap_usd: 1 });
    expect([...agent!.lanes].sort()).toEqual(["ask", "propose", "read"]);
    expect(agentForKey(db, `Bearer ${made.key}x`)).toBeNull();
    expect(agentForKey(db, `Basic ${made.key}`)).toBeNull();
  });

  it("stops working when revoked or expired", () => {
    const db = openDb(":memory:");
    const made = createAgentKey(db, base);
    if (!made.ok) throw new Error(made.error);
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(agentForKey(db, `Bearer ${made.key}`, later)).toBeNull();
    expect(keyState(made.row, later)).toBe("expired");
    expect(revokeAgentKey(db, made.row.key_id, "nikki.parker")).toBe(true);
    expect(agentForKey(db, `Bearer ${made.key}`)).toBeNull();
    expect(revokeAgentKey(db, made.row.key_id, "nikki.parker")).toBe(false);
  });

  it("refuses caps, lifetimes and names outside the limits", () => {
    const db = openDb(":memory:");
    expect(createAgentKey(db, { ...base, daily_cap_usd: 50 }).ok).toBe(false);
    expect(createAgentKey(db, { ...base, days: 90 }).ok).toBe(false);
    expect(createAgentKey(db, { ...base, name: "!!" }).ok).toBe(false);
    expect(createAgentKey(db, base).ok).toBe(true);
    expect(createAgentKey(db, base).ok).toBe(false);
  });

  it("changes a live key's name, lanes, cap and expiry in place, within the limits of a new key (D-113)", () => {
    const db = openDb(":memory:");
    const now = new Date("2026-09-25T12:00:00.000Z");
    const made = createAgentKey(db, base, now);
    if (!made.ok) throw new Error(made.error);
    const other = createAgentKey(db, { ...base, name: "other" }, now);
    if (!other.ok) throw new Error(other.error);
    const id = made.row.key_id;

    expect(updateAgentKey(db, { key_id: id, daily_cap_usd: 11, actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });
    expect(updateAgentKey(db, { key_id: id, days: 0, actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });
    expect(updateAgentKey(db, { key_id: id, days: 31, actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });
    expect(updateAgentKey(db, { key_id: id, name: "!!", actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });
    expect(updateAgentKey(db, { key_id: id, name: "Other", actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });

    const r = updateAgentKey(db, { key_id: id, name: "Connor Code", lanes: ["work", "nonsense"], daily_cap_usd: 2.5, days: 30, actor_id: "nikki.parker" }, now);
    if (!r.ok) throw new Error(r.error);
    expect(r.row).toMatchObject({ name: "connor-code", lanes: ["read", "work"], daily_cap_usd: 2.5, expires_at: "2026-10-25T12:00:00.000Z", key_hash: made.row.key_hash });
    expect(Object.keys(r.changes).sort()).toEqual(["daily_cap_usd", "expires_at", "lanes", "name"]);
    expect(r.changes.name).toEqual({ from: "connor-claude", to: "connor-code" });

    // The same secret keeps working, under the new name, with the new lanes.
    const agent = agentForKey(db, `Bearer ${made.key}`, now);
    expect(agent).toMatchObject({ name: "connor-code", actor_id: "agent.connor-code", daily_cap_usd: 2.5 });
    expect([...agent!.lanes].sort()).toEqual(["read", "work"]);

    // Shortening works too; nothing changed records nothing.
    const short = updateAgentKey(db, { key_id: id, days: 1, actor_id: "nikki.parker" }, now);
    expect(short.ok && short.row.expires_at).toBe("2026-09-26T12:00:00.000Z");
    expect(updateAgentKey(db, { key_id: id, name: "connor-code", lanes: ["work"], actor_id: "nikki.parker" }, now)).toMatchObject({ ok: true, changes: {} });
    const evs = db.select().from(S.workflow_events).all().filter((e) => e.event_type === "agent_key.changed");
    expect(evs).toHaveLength(2);
    expect(evs[0]).toMatchObject({ actor_id: "nikki.parker", related_object_id: id });

    // A former name stays the key's: no other key may take it.
    expect(updateAgentKey(db, { key_id: other.row.key_id, name: "connor-claude", actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });
    expect(createAgentKey(db, { ...base, name: "connor-claude" }, now).ok).toBe(false);

    // A revoked or expired key isn't changed.
    revokeAgentKey(db, other.row.key_id, "nikki.parker", now);
    expect(updateAgentKey(db, { key_id: other.row.key_id, days: 5, actor_id: "nikki.parker" }, now)).toMatchObject({ ok: false });
    expect(updateAgentKey(db, { key_id: id, days: 5, actor_id: "nikki.parker" }, new Date("2026-09-27T00:00:00.000Z"))).toMatchObject({ ok: false });
  });

  it("counts an agent's cap by who its runs are charged to, never by a correlation prefix (D-182)", () => {
    const db = openDb(":memory:");
    db.insert(S.ai_runs).values({ ...aiRun, correlation_id: "agent.helper:draft_rfp:1", spend_owner: "agent.helper", cost_usd: 0.3 }).run();
    // Its prefix, but charged to the system: work the agent's act only set off.
    db.insert(S.ai_runs).values({ ...aiRun, correlation_id: "agent.helper:check:2", spend_owner: "system", cost_usd: 5 }).run();
    // Charged to the agent under another id: a drafting run it started.
    db.insert(S.ai_runs).values({ ...aiRun, correlation_id: "draft-all-r1", spend_owner: "agent.helper", cost_usd: 0.2 }).run();
    expect(agentSpendToday(db, "helper")).toBeCloseTo(0.5);
  });

  it("keeps a renamed key's spend and requests with it (D-113)", () => {
    const db = openDb(":memory:");
    const made = createAgentKey(db, base);
    if (!made.ok) throw new Error(made.error);
    db.insert(S.ai_runs).values({ ...aiRun, correlation_id: "agent.connor-claude:draft_rfp:1", spend_owner: "agent.connor-claude", cost_usd: 0.4 }).run();
    const filed = fileRequest(db, { agent_name: "connor-claude", on_behalf_of: "nikki.parker", kind: "other", summary: "Call the buyer" });
    if (!filed.ok) throw new Error(filed.error);
    const r = updateAgentKey(db, { key_id: made.row.key_id, name: "connor-code", actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.error);
    expect(agentSpendToday(db, "connor-code")).toBeCloseTo(0.4);
    expect(requestsFor(db, "connor-code")).toHaveLength(1);
  });

  it("is off unless AGENT_ACCESS is on, and the endpoint skips the site password", () => {
    expect(agentAccessOn({})).toBe(false);
    expect(agentAccessOn({ AGENT_ACCESS: "true" })).toBe(false);
    expect(agentAccessOn({ AGENT_ACCESS: "on" })).toBe(true);
    expect(checkSiteGate("/api/mcp", null, "a-long-site-password")).toBe("open");
    expect(checkSiteGate("/api/mcpx", null, "a-long-site-password")).toBe("challenge");
    expect(checkSiteGate("/settings/agents", null, "a-long-site-password")).toBe("challenge");
  });
});

describe("agent requests (D-079)", () => {
  it("files an ask for a person, and only a person closes it", () => {
    const db = openDb(":memory:");
    expect(fileRequest(db, { agent_name: "c", on_behalf_of: "nikki.parker", kind: "approve_answers", summary: "Approve these" }).ok).toBe(false);
    expect(fileRequest(db, { agent_name: "c", on_behalf_of: "nikki.parker", kind: "approve_answers", summary: "Approve these", object_ids: ["nope"] }).ok).toBe(false);
    const filed = fileRequest(db, { agent_name: "c", on_behalf_of: "nikki.parker", kind: "other", summary: "Call the buyer about the page limit" });
    if (!filed.ok) throw new Error(filed.error);
    expect(openRequests(db)).toHaveLength(1);
    expect(decideRequest(db, { request_id: filed.request.request_id, actor_id: "agent.c", decision: "done" }).ok).toBe(false);
    expect(decideRequest(db, { request_id: filed.request.request_id, actor_id: "nikki.parker", decision: "approve" }).ok).toBe(false);
    expect(decideRequest(db, { request_id: filed.request.request_id, actor_id: "nikki.parker", decision: "decline" }).ok).toBe(true);
    expect(openRequests(db)).toHaveLength(0);
  });

  it("won't approve an answer the checks haven't read (AI plan phase 1)", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "1.01", category: "security", requirement_text: "q", normalized_requirement: "q" }).returning().get();
    const item = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "An answer.", status: "drafted" }).returning().get();
    const filed = fileRequest(db, { agent_name: "c", on_behalf_of: "nikki.parker", kind: "approve_answers", summary: "Approve this", object_ids: [item.response_item_id] });
    if (!filed.ok) throw new Error(filed.error);
    const r = decideRequest(db, { request_id: filed.request.request_id, actor_id: "nikki.parker", decision: "approve" });
    expect(r.ok).toBe(true);
    expect(db.select().from(S.response_items).get()!.status).toBe("drafted");
    expect(openRequests(db)).toHaveLength(0);
  });

  function checkedAnswers(state: "drafting" | "withdrawn_closed") {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: state }).returning().get();
    const item = (n: number, flags: S.GovernanceFlag[]) => {
      const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: n, source_label: `1.0${n}`, category: "security", requirement_text: "q", normalized_requirement: "q" }).returning().get();
      const row = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: `Answer ${n}.`, status: "owner_review", governance_flags: flags }).returning().get();
      recordEvent(db, { correlation_id: "c", rfp_id: rfp.rfp_id, actor_type: "system", actor_id: "governance.run", event_type: "response_item.governance_checked", related_object_type: "response_item", related_object_id: row.response_item_id });
      return row;
    };
    const clean = item(1, []);
    const red = item(2, [{ kind: "number_check", claim_text: "$600 billion", verdict: "red", detail: "The registry says $60B+." } as S.GovernanceFlag]);
    const filed = fileRequest(db, { agent_name: "c", on_behalf_of: "nikki.parker", kind: "approve_answers", summary: "Approve these", object_ids: [clean.response_item_id, red.response_item_id] });
    if (!filed.ok) throw new Error(filed.error);
    return { db, clean, red, request_id: filed.request.request_id };
  }
  const statusOf = (db: ReturnType<typeof openDb>, id: string) => db.select({ s: S.response_items.status }).from(S.response_items).where(eq(S.response_items.response_item_id, id)).get()!.s;

  it("leaves an answer with a contradicted statement for Review, where the person gives a reason", () => {
    const { db, clean, red, request_id } = checkedAnswers("drafting");
    const r = decideRequest(db, { request_id, actor_id: "nikki.parker", decision: "approve" });
    expect(r).toEqual({ ok: true, approved: 1, skipped: [{ id: red.response_item_id, error: "A check found a statement in it that may not be correct, so approve it on Review with your reason." }] });
    expect(statusOf(db, clean.response_item_id)).toBe("approved");
    expect(statusOf(db, red.response_item_id)).toBe("owner_review");
  });

  it("approves nothing on a closed RFP", () => {
    const { db, clean, request_id } = checkedAnswers("withdrawn_closed");
    const r = decideRequest(db, { request_id, actor_id: "nikki.parker", decision: "approve" });
    expect(r).toMatchObject({ ok: true, approved: 0 });
    expect(r.ok && r.skipped[0].error).toMatch(/nothing more is approved for it/);
    expect(statusOf(db, clean.response_item_id)).toBe("owner_review");
  });
});
