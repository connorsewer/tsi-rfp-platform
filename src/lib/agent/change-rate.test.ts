import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { chargeTo } from "@/lib/domain/charge";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { startJob, DRAFTING_KIND } from "@/lib/extract/jobs";
import { changingCalls } from "./change-rate";
import { MAX_AGENT_CHANGES_PER_HOUR } from "./key-limits";
import { agentForKey, createAgentKey, updateAgentKey } from "./keys";
import type { AgentIdentity } from "./ops";
import { LANES, runOp } from "./registry";

/**
 * D-568 step B. A key's cap on calls that change records in an hour. Earlier calls are planted
 * under their call ids, as runOp's charge writes them; the call under test runs through runOp.
 */

beforeEach(() => vi.stubEnv("AGENT_ACTS", "on"));
afterEach(() => vi.unstubAllEnvs());
const NOW = new Date("2026-11-04T15:00:00.000Z");
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => vi.useRealTimers());

const LEAD = "lead.one";
const tripwire = {
  generate: vi.fn(async () => {
    throw new Error("No model call is allowed in these tests.");
  }),
  judge: vi.fn(async () => {
    throw new Error("No model call is allowed in these tests.");
  }),
} as unknown as AiGateway;

function seed() {
  const db = openDb(":memory:");
  const person = (name: string, actor_id: string) => {
    const p = db.insert(S.people).values({ name }).returning().get();
    db.insert(S.accounts).values({ person_id: p.person_id, actor_id, role: "writer" }).run();
    return p;
  };
  person("Lead One", LEAD);
  const writer = person("Writer Two", "writer.two");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections RFP", issuer_name: "City of Regina", lifecycle_state: "drafting" }).returning().get();
  const q = db
    .insert(S.requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "3.2", requirement_text: "Describe your hours.", normalized_requirement: "describe your hours.", category: "service" })
    .returning()
    .get();
  return { db, rfp, q, writer };
}

function key(db: Db, name = "bid-assistant"): AgentIdentity & { key_id: string } {
  const created = createAgentKey(db, { name, on_behalf_of: LEAD, lanes: [...LANES], daily_cap_usd: 1, days: 7, created_by: LEAD });
  if (!created.ok) throw new Error(created.error);
  const agent = agentForKey(db, `Bearer ${created.key}`);
  if (!agent) throw new Error("The key didn't resolve.");
  return { ...agent, key_id: created.row.key_id };
}

const call = (db: Db, agent: AgentIdentity, name: string, args: Record<string, unknown>) => runOp({ db, gateway: tripwire, agent }, name, args) as Promise<Record<string, unknown>>;
const unit = (name: string, i: number) => `agent.${name}:owner_assign:${String(i).padStart(8, "0")}`;
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

/** An earlier call's event, written under its unit as runOp's charge writes it. */
function plantEvent(db: Db, rfp_id: string, name: string, u: string, at = minutesAgo(10)) {
  // The log is append-only, so the event is written at its time on the pinned clock.
  vi.setSystemTime(new Date(at));
  chargeTo({ owner: `agent.${name}`, via: "mcp", for: LEAD, turn_id: u }, () =>
    recordEvent(db, { correlation_id: u, rfp_id, event_type: "requirement.owner_assigned", actor_id: `agent.${name}`, related_object_type: "requirement", related_object_id: "r-x", metadata: {} }),
  );
  vi.setSystemTime(NOW);
}

/** An earlier call's proposal: answer words (action null), or a card (an act's name). */
function plantProposal(db: Db, rfp_id: string, u: string, action: string | null) {
  db.insert(S.proposed_changes)
    .values({ source: "chat", batch_id: u, rfp_id, target_type: action ? "action" : "response_item", target_id: action ?? "r-x", action, base_version: 1, base_text: "", current_version: 1, proposed_text: "Hours are 8 to 8.", decision: "pending", created_by: "agent.bid-assistant", created_at: minutesAgo(10) })
    .run();
}

const assign = (db: Db, agent: AgentIdentity, s: ReturnType<typeof seed>, extra: Record<string, unknown> = {}) =>
  call(db, agent, "owner_assign", { rfp_id: s.rfp.rfp_id, requirement_id: s.q.requirement_id, owner_id: s.writer.person_id, ...extra });
const ownerOf = (db: Db) => db.select().from(S.requirements).get()?.proposed_domain_owner_id ?? null;

describe("a key's cap on changing calls an hour (D-568 step B)", () => {
  it("refuses the call past the cap, writes nothing, and says when the key can change records again", async () => {
    const s = seed();
    const agent = key(s.db);
    for (let i = 0; i < MAX_AGENT_CHANGES_PER_HOUR; i++) plantEvent(s.db, s.rfp.rfp_id, agent.name, unit(agent.name, i), minutesAgo(50 - (i % 40)));
    await expect(assign(s.db, agent, s)).rejects.toThrow(`its limit of ${MAX_AGENT_CHANGES_PER_HOUR}. It can change records again at 15:10 UTC.`);
    expect(ownerOf(s.db)).toBeNull();
  });

  it("lets the last call under the cap through, and counts a call that writes several events once", async () => {
    const s = seed();
    const agent = key(s.db);
    for (let i = 0; i < MAX_AGENT_CHANGES_PER_HOUR - 1; i++) plantEvent(s.db, s.rfp.rfp_id, agent.name, unit(agent.name, i));
    plantEvent(s.db, s.rfp.rfp_id, agent.name, unit(agent.name, 0));
    expect(changingCalls(s.db, agent.name).size).toBe(MAX_AGENT_CHANGES_PER_HOUR - 1);
    expect(await assign(s.db, agent, s)).toMatchObject({ ok: true });
    await expect(assign(s.db, agent, s, { owner_id: null })).rejects.toThrow(/its limit/);
  });

  it("keeps reads, dry runs and undo_call open at the cap, and an Undo adds nothing to the count", async () => {
    const s = seed();
    const agent = key(s.db);
    const assigned = await assign(s.db, agent, s);
    for (let i = 1; i < MAX_AGENT_CHANGES_PER_HOUR; i++) plantEvent(s.db, s.rfp.rfp_id, agent.name, unit(agent.name, i));
    expect(changingCalls(s.db, agent.name).size).toBe(MAX_AGENT_CHANGES_PER_HOUR);
    expect(await assign(s.db, agent, s, { owner_id: null, dry_run: true })).toMatchObject({ would: "run" });
    expect(await call(s.db, agent, "list_rfps", {})).toBeTruthy();
    expect(await call(s.db, agent, "undo_call", { call_id: assigned.call_id })).toMatchObject({ ok: true });
    expect(ownerOf(s.db)).toBeNull();
    expect(changingCalls(s.db, agent.name).size).toBe(MAX_AGENT_CHANGES_PER_HOUR);
  });

  it("counts a call that only started a background run, and one that proposed words, but never a card", async () => {
    const s = seed();
    const agent = key(s.db);
    for (let i = 0; i < 40; i++) startJob(s.db, { kind: DRAFTING_KIND, rfp_id: s.rfp.rfp_id, correlation_id: `j-${i}`, progress_message: "Drafting", payload: { spend_owner: agent.actor_id, via: "mcp", turn_id: unit(agent.name, i) } });
    for (let i = 40; i < 80; i++) plantProposal(s.db, s.rfp.rfp_id, unit(agent.name, i), null);
    for (let i = 80; i < 200; i++) plantProposal(s.db, s.rfp.rfp_id, unit(agent.name, i), "plan_draw");
    expect(changingCalls(s.db, agent.name).size).toBe(80);
    expect(await assign(s.db, agent, s)).toMatchObject({ ok: true });
  });

  it("drops calls older than an hour, and counts no other key's calls", async () => {
    const s = seed();
    const agent = key(s.db);
    const other = key(s.db, "other-agent");
    for (let i = 0; i < MAX_AGENT_CHANGES_PER_HOUR; i++) plantEvent(s.db, s.rfp.rfp_id, agent.name, unit(agent.name, i), minutesAgo(61));
    for (let i = 0; i < MAX_AGENT_CHANGES_PER_HOUR; i++) plantEvent(s.db, s.rfp.rfp_id, other.name, unit(other.name, i));
    expect(changingCalls(s.db, agent.name).size).toBe(0);
    expect(await assign(s.db, agent, s)).toMatchObject({ ok: true });
  });

  it("never counts a refused call", async () => {
    const s = seed();
    const agent = key(s.db);
    expect(await assign(s.db, agent, s, { owner_id: "nobody" })).toMatchObject({ ok: false });
    expect(changingCalls(s.db, agent.name).size).toBe(0);
  });

  it("keeps the count across a rename (D-113)", async () => {
    const s = seed();
    const agent = key(s.db);
    for (let i = 0; i < MAX_AGENT_CHANGES_PER_HOUR; i++) plantEvent(s.db, s.rfp.rfp_id, agent.name, unit(agent.name, i));
    const renamed = updateAgentKey(s.db, { key_id: agent.key_id, name: "drafting-helper", actor_id: LEAD });
    expect(renamed.ok).toBe(true);
    await expect(assign(s.db, { ...agent, name: "drafting-helper", actor_id: "agent.drafting-helper" }, s)).rejects.toThrow(/its limit/);
  });
});
