import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { checkSiteGate } from "@/lib/shell/site-gate";
import { agentAccessOn, agentForKey, createAgentKey, keyState, listAgentKeys, revokeAgentKey } from "./keys";
import { decideRequest, fileRequest, openRequests } from "./requests";

const base = { name: "Connor Claude", on_behalf_of: "nikki.parker", lanes: ["propose" as const, "ask" as const], daily_cap_usd: 1, days: 7, created_by: "nikki.parker" };

describe("agent keys (D-079)", () => {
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
});
