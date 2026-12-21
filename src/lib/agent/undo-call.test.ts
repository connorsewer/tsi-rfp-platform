import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definitions } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { startJob, DRAFTING_KIND } from "@/lib/extract/jobs";
import { agentDoor } from "./acts";
import { agentForKey, createAgentKey } from "./keys";
import type { AgentIdentity, OpKind } from "./ops";
import { LANES, runOp } from "./registry";

/**
 * D-568 step C. undo_call takes back what one of a key's calls changed, with the reverses Ask's Undo
 * this turn uses. No model is called: the gateway fails the test if anything reaches it.
 */

beforeEach(() => vi.stubEnv("AGENT_ACTS", "on"));
afterEach(() => vi.unstubAllEnvs());
// Pinned clock: the plan's dates are fixed days, and the acts check them against today.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-04T15:00:00.000Z") }));
afterEach(() => vi.useRealTimers());

const LEAD = "lead.one";
const AGENT = "agent.bid-assistant";

const tripwire = {
  generate: vi.fn(async () => {
    throw new Error("No model call is allowed in these tests.");
  }),
  judge: vi.fn(async () => {
    throw new Error("No model call is allowed in these tests.");
  }),
} as unknown as AiGateway;

/** An RFP in drafting with one question, one planned task, and two writers. */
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
  const task = db
    .insert(S.tasks)
    .values({ rfp_id: rfp.rfp_id, task_type: "draft_responses", title: "Draft security answers", owner_role: "proposal_writer", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-22T00:00:00.000Z" })
    .returning()
    .get();
  return { db, rfp, q, task, writer };
}

/** A hosted key for Lead One, resolved as /api/mcp resolves it. */
function key(db: Db, name = "bid-assistant", lanes: OpKind[] = [...LANES]): AgentIdentity {
  const created = createAgentKey(db, { name, on_behalf_of: LEAD, lanes, daily_cap_usd: 1, days: 7, created_by: LEAD });
  if (!created.ok) throw new Error(created.error);
  const agent = agentForKey(db, `Bearer ${created.key}`);
  if (!agent) throw new Error("The key didn't resolve.");
  return agent;
}

const call = (db: Db, agent: AgentIdentity, name: string, args: Record<string, unknown>) => runOp({ db, gateway: tripwire, agent }, name, args) as Promise<Record<string, unknown>>;
const unit = sql`json_extract(${S.workflow_events.metadata}, '$.turn_id')`;
const tables = (db: Db) => ({
  requirements: db.select().from(S.requirements).all(),
  tasks: db.select().from(S.tasks).all(),
  rfps: db.select().from(S.rfp_opportunities).all(),
});

describe("undo_call (D-568)", () => {
  it("gives every act a key runs a way back: a reverse, or words that wait and undo_call withdraws", () => {
    for (const def of definitions()) if (agentDoor(def, new Set(LANES), "writer") === "runs") expect(def.proposes || def.undo === "reversed", def.name).toBeTruthy();
  });

  it("takes back an owner assigned, a task edited under its own correlation id, and an RFP closed, each by its call", async () => {
    const { db, rfp, q, task, writer } = seed();
    const agent = key(db);
    const before = tables(db);

    const assigned = await call(db, agent, "owner_assign", { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, owner_id: writer.person_id });
    const edited = await call(db, agent, "plan_edit_task", { rfp_id: rfp.rfp_id, task_id: task.task_id, title: "Draft the security section", due: "2026-10-20" });
    const closed = await call(db, agent, "rfp_close", { rfp_id: rfp.rfp_id, reason: "withdrawn", note: "Out of scope." });
    for (const r of [assigned, edited, closed]) expect(r, JSON.stringify(r)).toMatchObject({ ok: true, call_id: expect.stringMatching(/^agent\.bid-assistant:[a-z_]+:[0-9a-f]{8}$/) });
    // The task edit keeps its own correlation id; the call id is on it all the same.
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.related_object_id, task.task_id)).all().every((e) => e.correlation_id !== edited.call_id && e.metadata.turn_id === edited.call_id)).toBe(true);

    // Every event a call wrote is the agent's, for its person.
    for (const r of [assigned, edited, closed]) {
      const wrote = db.select().from(S.workflow_events).where(eq(unit, r.call_id as string)).all();
      expect(wrote.length).toBeGreaterThan(0);
      for (const e of wrote) expect(e, e.event_type).toMatchObject({ actor_id: AGENT, metadata: { via: "mcp", on_behalf_of: LEAD } });
    }

    // Newest first, as a person would: the close, then the edit, then the owner.
    for (const r of [closed, edited, assigned]) expect(await call(db, agent, "undo_call", { call_id: r.call_id })).toMatchObject({ ok: true, message: "Undid 1 change.", kept: [] });
    expect(tables(db)).toEqual(before);

    const undos = db.select().from(S.workflow_events).where(sql`json_extract(${S.workflow_events.metadata}, '$.undoes_turn') is not null`).all();
    expect(undos.length).toBeGreaterThan(0);
    for (const e of undos) expect(e, e.event_type).toMatchObject({ actor_id: AGENT, metadata: { via: "mcp", on_behalf_of: LEAD } });
    // A reversing event is never a call's own write.
    expect(undos.filter((e) => e.metadata.turn_id)).toEqual([]);

    expect(await call(db, agent, "undo_call", { call_id: assigned.call_id })).toMatchObject({ ok: false, code: "moved_on", message: expect.stringContaining("nothing from this call is left to undo") });
  });

  it("stops at a change a person made since, and leaves it", async () => {
    const { db, rfp, task } = seed();
    const agent = key(db);
    const edited = await call(db, agent, "plan_edit_task", { rfp_id: rfp.rfp_id, task_id: task.task_id, title: "Draft the security section", due: "2026-10-20" });
    await runOp({ db, gateway: tripwire, agent: key(db, "other-agent") }, "plan_edit_task", { rfp_id: rfp.rfp_id, task_id: task.task_id, title: "Security, final", due: "2026-10-20" });
    expect(await call(db, agent, "undo_call", { call_id: edited.call_id })).toMatchObject({ ok: false, code: "moved_on", reversed: [] });
    expect(db.select().from(S.tasks).where(eq(S.tasks.task_id, task.task_id)).get()).toMatchObject({ title: "Security, final" });
  });

  it("undoes only the key's own calls: another agent's call and a person's turn find nothing", async () => {
    const { db, rfp, q, writer } = seed();
    const mine = key(db);
    const theirs = key(db, "other-agent");
    const assigned = await call(db, theirs, "owner_assign", { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, owner_id: writer.person_id });
    const missing = expect.stringContaining("that call is not one of this agent's");
    expect(await call(db, mine, "undo_call", { call_id: assigned.call_id })).toMatchObject({ ok: false, code: "not_allowed", message: missing });
    // Its own name on another agent's id still finds none of that agent's events.
    const forged = String(assigned.call_id).replace("agent.other-agent:", "agent.bid-assistant:");
    expect(await call(db, mine, "undo_call", { call_id: forged })).toMatchObject({ ok: false, message: missing });
    expect(await call(db, mine, "undo_call", { call_id: "turn-1" })).toMatchObject({ ok: false, message: missing });
    expect(db.select().from(S.requirements).get()?.proposed_domain_owner_id).toBe(writer.person_id);
  });

  it("never undoes an Undo: no redo", async () => {
    const { db } = seed();
    expect(await call(db, key(db), "undo_call", { call_id: "agent.bid-assistant:undo_call:0a1b2c3d" })).toMatchObject({ ok: false, message: expect.stringContaining("that call was an Undo") });
  });

  it("waits while a run the call started is still writing", async () => {
    const { db, rfp, q, writer } = seed();
    const agent = key(db);
    const assigned = await call(db, agent, "owner_assign", { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, owner_id: writer.person_id });
    const job = startJob(db, { kind: DRAFTING_KIND, rfp_id: rfp.rfp_id, correlation_id: "drafting-1", progress_message: "Drafting", payload: { spend_owner: AGENT, via: "mcp", turn_id: assigned.call_id } });
    expect(await call(db, agent, "undo_call", { call_id: assigned.call_id })).toMatchObject({ ok: false, message: expect.stringContaining("the drafting this call started is still running") });
    db.update(S.jobs).set({ status: "succeeded", finished_at: new Date().toISOString() }).where(eq(S.jobs.job_id, job.job_id)).run();
    expect(await call(db, agent, "undo_call", { call_id: assigned.call_id })).toMatchObject({ ok: true });
  });

  it("withdraws words a call proposed that still wait", async () => {
    const { db, rfp, q } = seed();
    const agent = key(db);
    const call_id = "agent.bid-assistant:answer_revise:0a1b2c3d";
    const waiting = db
      .insert(S.proposed_changes)
      .values({ source: "chat", batch_id: call_id, rfp_id: rfp.rfp_id, target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "Hours are 8 to 5.", current_version: 1, proposed_text: "Hours are 8 to 8.", decision: "pending", created_by: AGENT })
      .returning()
      .get();
    expect(await call(db, agent, "undo_call", { call_id })).toMatchObject({ ok: true, message: "Withdrew the new words it proposed for 1 answer.", withdrawn: 1 });
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, waiting.proposed_change_id)).get()).toMatchObject({ decision: "rejected", note: "Withdrawn when its call was undone." });
  });

  it("reads only once the key's person can't change anything, and keeps to the work lane", async () => {
    const { db, rfp, q, writer } = seed();
    const agent = key(db);
    const reader = key(db, "reader", ["read", "propose"]);
    const assigned = await call(db, agent, "owner_assign", { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, owner_id: writer.person_id });
    await expect(runOp({ db, gateway: tripwire, agent: reader }, "undo_call", { call_id: assigned.call_id })).rejects.toThrow("undo_call is a work tool");
    db.update(S.accounts).set({ role: "viewer" }).where(eq(S.accounts.actor_id, LEAD)).run();
    expect(await call(db, agent, "undo_call", { call_id: assigned.call_id })).toMatchObject({ ok: false, message: expect.stringContaining("cannot change anything now") });
    expect(db.select().from(S.requirements).get()?.proposed_domain_owner_id).toBe(writer.person_id);
  });
});
