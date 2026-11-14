import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { checkInBackground } from "@/lib/draft/check-answer";
import { runDetached } from "@/lib/extract/jobs";
import { agentForKey, createAgentKey } from "./keys";
import { MAX_OPEN_REQUESTS_PER_AGENT } from "./requests";
import { localAgent, runOp } from "./registry";
import { assignQuestionOwners } from "@/lib/write/owners";

/** D-519: drafting waits for the pursue decision again, for this test only. */
const offBeforePursue = () => {
  vi.stubEnv("DRAFT_BEFORE_PURSUE", "off");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};

/**
 * The agent ops that change data (ask_person) or spend money (draft_all). No model is ever called
 * here: draft_all's detached run is captured and never started. The ops that wrote answers, recorded
 * an expert's reply or confirmed a field are gone (D-440); acts.test.ts checks that they refuse.
 */

vi.mock("@/lib/extract/jobs", async (original) => ({ ...(await original<typeof import("@/lib/extract/jobs")>()), runDetached: vi.fn() }));
vi.mock("@/lib/draft/check-answer", async (original) => ({ ...(await original<typeof import("@/lib/draft/check-answer")>()), checkInBackground: vi.fn() }));

const detached = vi.mocked(runDetached);
const checked = vi.mocked(checkInBackground);

/** A gateway that fails the test if anything asks it for a model call. */
function tripwire() {
  const generate = vi.fn(async () => {
    throw new Error("No model call is allowed in these tests.");
  });
  const judge = vi.fn(async () => {
    throw new Error("No model call is allowed in these tests.");
  });
  return { gateway: { generate, judge } as unknown as AiGateway, generate, judge };
}


function seed(lifecycle_state: (typeof S.rfp_opportunities.$inferInsert)["lifecycle_state"] = "drafting") {
  const db = openDb(":memory:");
  const wire = tripwire();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections RFP", issuer_name: "City of Regina", lifecycle_state }).returning().get();
  const question = (rfp_id: string, ordinal: number, over: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db
      .insert(S.requirements)
      .values({ rfp_id, ordinal, requirement_text: `Question ${ordinal}.`, normalized_requirement: `question ${ordinal}.`, category: "general", ...over })
      .returning()
      .get();
  const agent = localAgent({ write: true, env: {} });
  const ctx = { db, gateway: wire.gateway, agent };
  return { db, ctx, rfp, question, wire, agent };
}

function practiceRfp(db: Db) {
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Practice: City of Fairview", issuer_name: "City of Fairview (practice)", lifecycle_state: "drafting" }).returning().get();
  db.insert(S.practice_rfps).values({ rfp_id: rfp.rfp_id, actor_id: "nikki.parker" }).run();
  return rfp;
}

/** A past draft's cost on this RFP, so draft_all's estimate is known rather than read from the price table. */
function observedDraftCost(db: Db, rfp_id: string, cost_usd: number) {
  db.insert(S.ai_runs)
    .values({ rfp_id, correlation_id: "draft-earlier", task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok", cost_usd })
    .run();
}

/** What the agent itself has spent today: a run charged to it (D-182). */
function agentSpent(db: Db, name: string, cost_usd: number) {
  db.insert(S.ai_runs)
    .values({ correlation_id: `agent.${name}:earlier`, spend_owner: `agent.${name}`, task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok", cost_usd })
    .run();
}

function eventsOf(db: Db, event_type: (typeof S.workflow_events.$inferInsert)["event_type"]) {
  return db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, event_type)).all();
}

/** An identity from a hosted key that may propose and ask, but not work. */
function proposeAndAskKey(db: Db) {
  const made = createAgentKey(db, { name: "Connor Claude", on_behalf_of: "nikki.parker", lanes: ["propose", "ask"], daily_cap_usd: 1, days: 7, created_by: "nikki.parker" });
  if (!made.ok) throw new Error(made.error);
  const agent = agentForKey(db, `Bearer ${made.key}`);
  if (!agent) throw new Error("key did not resolve");
  return agent;
}

beforeEach(() => {
  detached.mockClear();
  checked.mockClear();
});

describe("draft_all: spends money, so it queues a job and calls no model", () => {
  function drafting() {
    const s = seed();
    const q1 = s.question(s.rfp.rfp_id, 1);
    const q2 = s.question(s.rfp.rfp_id, 2);
    const q3 = s.question(s.rfp.rfp_id, 3);
    s.question(s.rfp.rfp_id, 4, { kind: "instruction" });
    s.db.insert(S.response_items).values({ rfp_id: s.rfp.rfp_id, requirement_id: q3.requirement_id, response_text: "Already drafted.", status: "drafted" }).run();
    observedDraftCost(s.db, s.rfp.rfp_id, 0.05);
    return { ...s, q1, q2, q3 };
  }

  it("opens a running drafting job for the open questions, hands it off detached, and calls no model", async () => {
    const { db, ctx, rfp, wire } = drafting();
    const r = (await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })) as Record<string, unknown>;
    expect(r).toEqual({ started: true, job_id: expect.any(String), questions_open: 2, will_draft: 2, estimated_usd: 0.1, budget_left_usd: 2 });

    const job = db.select().from(S.jobs).where(eq(S.jobs.job_id, r.job_id as string)).get()!;
    expect(job).toMatchObject({ kind: "drafting", rfp_id: rfp.rfp_id, status: "running", progress: 0, progress_message: "2 to draft" });
    expect(job.correlation_id).toMatch(/^agent\.local:draft_all:/);
    // D-182: the run is charged to the agent, so its daily cap counts it.
    expect(job.payload).toMatchObject({ spend_owner: "agent.local", via: "mcp" });

    expect(detached).toHaveBeenCalledTimes(1);
    expect(detached).toHaveBeenCalledWith(db, job.job_id, expect.any(Function));
    expect(wire.generate).not.toHaveBeenCalled();
    expect(wire.judge).not.toHaveBeenCalled();
    // Nothing drafted yet: the one answer is the one that was already there.
    expect(db.select().from(S.response_items).all()).toHaveLength(1);
  });

  it("drafts no more than the limit", async () => {
    const { ctx, rfp } = drafting();
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id, limit: 1 })).toMatchObject({ started: true, questions_open: 2, will_draft: 1, estimated_usd: 0.05 });
    await expect(runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id, limit: 0 })).rejects.toThrow();
  });

  it("drafts only as many as the agent's remaining daily budget covers", async () => {
    const { db, ctx, rfp } = drafting();
    agentSpent(db, "local", 1.94);
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })).toMatchObject({ started: true, will_draft: 1, estimated_usd: 0.05, budget_left_usd: 0.06 });
  });

  it("stops between drafts once the agent's cap is spent, by this run or one on another RFP", async () => {
    const { db, ctx, rfp, wire, q1, q2 } = drafting();
    const r = (await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })) as Record<string, unknown>;
    expect(r).toMatchObject({ started: true, will_draft: 2 });
    // Two questions close enough in words that linking them would ask the judge, a paid call.
    for (const id of [q1.requirement_id, q2.requirement_id]) db.update(S.requirements).set({ requirement_text: "Describe how the firm keeps client data secure during the contract." }).where(eq(S.requirements.requirement_id, id)).run();
    // Another run spends the rest of the day's cap before this one drafts.
    agentSpent(db, "local", 2);
    const run = detached.mock.calls[0][2] as () => Promise<unknown>;
    await run();
    const job = db.select().from(S.jobs).where(eq(S.jobs.job_id, r.job_id as string)).get()!;
    expect(job.status).toBe("failed");
    expect(job.error).toBe("The agent's daily budget is used up. It resets at midnight UTC. No question was drafted.");
    expect(db.select().from(S.response_items).all()).toHaveLength(1);
    // Not even the paid pass that links reworded questions runs.
    expect(wire.generate).not.toHaveBeenCalled();
    expect(wire.judge).not.toHaveBeenCalled();
  });

  it("refuses when what is left of the budget covers no draft, and opens no job", async () => {
    const { db, ctx, rfp } = drafting();
    agentSpent(db, "local", 1.98);
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })).toEqual({
      error: "The agent's daily budget has $0.02 left, not enough for one draft. It resets at midnight UTC.",
    });
    expect(db.select().from(S.jobs).all()).toEqual([]);
    expect(detached).not.toHaveBeenCalled();
  });

  it("refuses outright once the daily cap is spent, but a dry run still answers", async () => {
    const { db, ctx, rfp } = drafting();
    agentSpent(db, "local", 2);
    await expect(runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })).rejects.toThrow(/daily cap/);
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id, dry_run: true })).toMatchObject({ would: "draft", will_draft: 0, budget_left_usd: 0 });
    expect(db.select().from(S.jobs).all()).toEqual([]);
  });

  it("a dry run says what it would draft and what it would cost, and opens no job", async () => {
    const { db, ctx, rfp, wire } = drafting();
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id, dry_run: true })).toEqual({ would: "draft", questions_open: 2, will_draft: 2, estimated_usd: 0.1, budget_left_usd: 2 });
    expect(db.select().from(S.jobs).all()).toEqual([]);
    expect(detached).not.toHaveBeenCalled();
    expect(wire.generate).not.toHaveBeenCalled();
  });

  it("refuses a second run while one is going on the same RFP", async () => {
    const { db, ctx, rfp } = drafting();
    await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id });
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })).toEqual({ error: "A drafting run is already going on this RFP. Follow it with list_jobs." });
    expect(db.select().from(S.jobs).all()).toHaveLength(1);
    expect(detached).toHaveBeenCalledTimes(1);
  });

  it("refuses when every question already has a draft", async () => {
    const { db, ctx, rfp, q1, q2 } = drafting();
    for (const q of [q1, q2]) db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Drafted.", status: "drafted" }).run();
    expect(await runOp(ctx, "draft_all", { rfp_id: rfp.rfp_id })).toEqual({ error: "Every question the library can answer has a draft." });
  });

  it("refuses an unknown RFP, a closed one, one before the pursue decision, and a practice RFP", async () => {
    offBeforePursue(); // D-519: the vault rule, with the switch turned back
    const { db, ctx, question } = seed();
    expect(await runOp(ctx, "draft_all", { rfp_id: "nope" })).toEqual({ error: "No such RFP." });

    const closed = db.insert(S.rfp_opportunities).values({ rfp_name: "Old", issuer_name: "Old", lifecycle_state: "won_closed" }).returning().get();
    question(closed.rfp_id, 1);
    expect(await runOp(ctx, "draft_all", { rfp_id: closed.rfp_id })).toEqual({ error: "This RFP is closed (won), so nothing more is drafted for it." });

    const early = db.insert(S.rfp_opportunities).values({ rfp_name: "Early", issuer_name: "Early", lifecycle_state: "decision_pending" }).returning().get();
    question(early.rfp_id, 1);
    expect(await runOp(ctx, "draft_all", { rfp_id: early.rfp_id })).toEqual({
      error: "Drafting starts after the pursue decision. This RFP is in Triage. Before the decision it needs a pre-decision authorization that permits response drafting.",
    });

    const practice = practiceRfp(db);
    question(practice.rfp_id, 1);
    expect(await runOp(ctx, "draft_all", { rfp_id: practice.rfp_id })).toEqual({ error: `No RFP ${practice.rfp_id}.` });

    expect(db.select().from(S.jobs).all()).toEqual([]);
    expect(detached).not.toHaveBeenCalled();
  });

  it("drafts before the decision when a person authorized pre-decision drafting", async () => {
    const { db, ctx, question } = seed();
    const early = db.insert(S.rfp_opportunities).values({ rfp_name: "Early", issuer_name: "Early", lifecycle_state: "decision_pending" }).returning().get();
    question(early.rfp_id, 1);
    observedDraftCost(db, early.rfp_id, 0.05);
    db.insert(S.pre_decision_work_authorizations)
      .values({
        rfp_id: early.rfp_id,
        authorized_by: "nikki.parker",
        decision_due_at: new Date(Date.now() + 86_400_000).toISOString(),
        permitted_task_types: ["response_drafting"],
        effort_cap_hours: 4,
        expiration_at: new Date(Date.now() + 86_400_000).toISOString(),
        escalation_owner_id: "nikki.parker",
        status: "active",
      })
      .run();
    expect(await runOp(ctx, "draft_all", { rfp_id: early.rfp_id })).toMatchObject({ started: true, will_draft: 1 });
  });

  it("is a work tool: a read-only agent, or a key without the work lane, can't call it", async () => {
    const { db, rfp, wire } = seed();
    await expect(runOp({ db, gateway: wire.gateway, agent: localAgent({ write: false, env: {} }) }, "draft_all", { rfp_id: rfp.rfp_id })).rejects.toThrow(/draft_all is a work tool/);
    await expect(runOp({ db, gateway: wire.gateway, agent: proposeAndAskKey(db) }, "draft_all", { rfp_id: rfp.rfp_id, dry_run: true })).rejects.toThrow(/may only use/);
    expect(db.select().from(S.jobs).all()).toEqual([]);
  });
});

describe("ask_person", () => {
  function withAnswers() {
    const s = seed();
    const q1 = s.question(s.rfp.rfp_id, 1);
    const q2 = s.question(s.rfp.rfp_id, 2);
    const a1 = s.db.insert(S.response_items).values({ rfp_id: s.rfp.rfp_id, requirement_id: q1.requirement_id, response_text: "One.", status: "owner_review" }).returning().get();
    const a2 = s.db.insert(S.response_items).values({ rfp_id: s.rfp.rfp_id, requirement_id: q2.requirement_id, response_text: "Two.", status: "owner_review" }).returning().get();
    return { ...s, a1, a2 };
  }

  it("files an approval request in Today for the person, approves nothing itself, and logs it as the agent", async () => {
    const { db, ctx, rfp, a1, a2 } = withAnswers();
    const r = (await runOp(ctx, "ask_person", {
      kind: "approve_answers",
      summary: "Approve 2 clean answers on Collections RFP",
      rationale: "Checks ran clean.",
      object_ids: [a1.response_item_id, a2.response_item_id, a1.response_item_id],
    })) as Record<string, unknown>;
    expect(r).toEqual({ request_id: expect.any(String), status: "open", open_in_app: `/rfps/${rfp.rfp_id}/drafting` });

    const row = db.select().from(S.agent_requests).where(eq(S.agent_requests.request_id, r.request_id as string)).get()!;
    expect(row).toMatchObject({
      agent_name: "local",
      on_behalf_of: "nikki.parker",
      kind: "approve_answers",
      // Taken from the answers when the agent names no RFP; duplicates dropped.
      rfp_id: rfp.rfp_id,
      object_ids: [a1.response_item_id, a2.response_item_id],
      summary: "Approve 2 clean answers on Collections RFP",
      rationale: "Checks ran clean.",
      status: "open",
    });
    const [event] = eventsOf(db, "agent_request.created");
    expect(event).toMatchObject({ rfp_id: rfp.rfp_id, actor_type: "integration", actor_id: "agent.local", new_state: "open", related_object_id: row.request_id, metadata: { kind: "approve_answers", objects: 2 } });

    // Rule 12: the ask is filed; the answers are exactly as they were.
    expect(db.select({ s: S.response_items.status }).from(S.response_items).all().map((x) => x.s)).toEqual(["owner_review", "owner_review"]);
    expect(eventsOf(db, "response_item.approved")).toEqual([]);
  });

  it("files a request for a decision on the RFP's decision page", async () => {
    const { ctx, rfp } = withAnswers();
    expect(await runOp(ctx, "ask_person", { kind: "pursue_decision", summary: "Record the pursue decision on Regina", rfp_id: rfp.rfp_id })).toMatchObject({
      status: "open",
      open_in_app: `/rfps/${rfp.rfp_id}/decision`,
    });
  });

  it("refuses an approval with no answers, unknown answers, or answers from another RFP", async () => {
    const { db, ctx, rfp, question, a1 } = withAnswers();
    expect(await runOp(ctx, "ask_person", { kind: "approve_answers", summary: "Approve these please" })).toEqual({ error: "List the answers (response_item_id) to approve." });
    expect(await runOp(ctx, "ask_person", { kind: "approve_answers", summary: "Approve these please", object_ids: [a1.response_item_id, "nope"] })).toEqual({
      error: "Some of those answers don't exist.",
    });
    const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other", lifecycle_state: "drafting" }).returning().get();
    const oq = question(other.rfp_id, 1);
    const oa = db.insert(S.response_items).values({ rfp_id: other.rfp_id, requirement_id: oq.requirement_id, response_text: "x", status: "drafted" }).returning().get();
    expect(await runOp(ctx, "ask_person", { kind: "approve_answers", summary: "Approve these please", rfp_id: rfp.rfp_id, object_ids: [a1.response_item_id, oa.response_item_id] })).toEqual({
      error: "Every answer must belong to that RFP.",
    });
    expect(db.select().from(S.agent_requests).all()).toEqual([]);
  });

  it("refuses an unknown RFP, a practice RFP, and answers on a practice RFP", async () => {
    const { db, ctx, question } = withAnswers();
    expect(await runOp(ctx, "ask_person", { kind: "tier_assignment", summary: "Set the tier please", rfp_id: "nope" })).toEqual({ error: "No RFP nope." });
    const practice = practiceRfp(db);
    expect(await runOp(ctx, "ask_person", { kind: "tier_assignment", summary: "Set the tier please", rfp_id: practice.rfp_id })).toEqual({ error: `No RFP ${practice.rfp_id}.` });
    const pq = question(practice.rfp_id, 1);
    const pa = db.insert(S.response_items).values({ rfp_id: practice.rfp_id, requirement_id: pq.requirement_id, response_text: "x", status: "drafted" }).returning().get();
    expect(await runOp(ctx, "ask_person", { kind: "approve_answers", summary: "Approve these please", object_ids: [pa.response_item_id] })).toEqual({ error: `No answer ${pa.response_item_id}.` });
    expect(db.select().from(S.agent_requests).all()).toEqual([]);
  });

  it("refuses a summary too short to read and a kind outside the list", async () => {
    const { ctx } = withAnswers();
    await expect(runOp(ctx, "ask_person", { kind: "other", summary: "Hi" })).rejects.toThrow();
    await expect(runOp(ctx, "ask_person", { kind: "approve_everything", summary: "Approve it all now" })).rejects.toThrow();
  });

  it(`stops at ${MAX_OPEN_REQUESTS_PER_AGENT} open requests per agent`, async () => {
    const { db, ctx } = withAnswers();
    for (let i = 0; i < MAX_OPEN_REQUESTS_PER_AGENT; i++) expect(await runOp(ctx, "ask_person", { kind: "other", summary: `Please look at item ${i}` })).toMatchObject({ status: "open" });
    expect(await runOp(ctx, "ask_person", { kind: "other", summary: "One more please" })).toEqual({
      error: `This agent already has ${MAX_OPEN_REQUESTS_PER_AGENT} open requests. Wait for a person to work through them.`,
    });
    expect(db.select().from(S.agent_requests).where(and(eq(S.agent_requests.agent_name, "local"), eq(S.agent_requests.status, "open"))).all()).toHaveLength(MAX_OPEN_REQUESTS_PER_AGENT);
  });

  it("is an ask tool: a read-only agent can't call it, a hosted key with the ask lane can", async () => {
    const { db, wire } = withAnswers();
    await expect(runOp({ db, gateway: wire.gateway, agent: localAgent({ write: false, env: {} }) }, "ask_person", { kind: "other", summary: "Please look at this" })).rejects.toThrow(/ask_person is a ask tool/);
    const agent = proposeAndAskKey(db);
    expect(await runOp({ db, gateway: wire.gateway, agent }, "ask_person", { kind: "other", summary: "Please look at this" })).toMatchObject({ status: "open" });
    expect(db.select().from(S.agent_requests).get()).toMatchObject({ agent_name: "connor-claude", on_behalf_of: "nikki.parker" });
  });
});

describe("agent writes on a closed RFP", () => {
  function closed() {
    const s = seed("lost_closed");
    const q = s.question(s.rfp.rfp_id, 1);
    return { ...s, q };
  }

  it("ask_person refuses a closed RFP, named or reached through the answers", async () => {
    const { db, ctx, rfp, q } = closed();
    const error = "This RFP is closed (lost), so nothing more is asked for it.";
    expect(await runOp(ctx, "ask_person", { kind: "tier_assignment", summary: "Set the tier please", rfp_id: rfp.rfp_id })).toEqual({ error });
    const a = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "x", status: "owner_review" }).returning().get();
    expect(await runOp(ctx, "ask_person", { kind: "approve_answers", summary: "Approve these please", object_ids: [a.response_item_id] })).toEqual({ error });
    expect(db.select().from(S.agent_requests).all()).toEqual([]);
  });

  it("ask_person to promote refuses library entries that don't exist, and files one for entries that do", async () => {
    const { db, ctx } = seed();
    const entry = db
      .insert(S.content_items)
      .values({ content_type: "atomic_answer", content_text_or_reference: "TSI answers calls from 8 to 8.", origin: "responsive_export", title: "Hours", content_hash: "h" })
      .returning()
      .get();
    expect(await runOp(ctx, "ask_person", { kind: "promote_to_trusted", summary: "Promote these entries", object_ids: [entry.content_item_id, "nope"] })).toEqual({
      error: "Some of those library entries don't exist.",
    });
    expect(db.select().from(S.agent_requests).all()).toEqual([]);
    expect(await runOp(ctx, "ask_person", { kind: "promote_to_trusted", summary: "Promote this entry", object_ids: [entry.content_item_id] })).toMatchObject({
      status: "open",
      open_in_app: `/content/${entry.content_item_id}`,
    });
  });
});

describe("the log says the agent did it, under the call's correlation id; a person's writes read as before", () => {
  it("set_question_owner: the whole batch under the call's id", async () => {
    const { db, ctx, rfp, question } = seed();
    const maya = db.insert(S.people).values({ name: "Maya Chen" }).returning().get();
    db.insert(S.accounts).values({ person_id: maya.person_id, actor_id: "maya.chen", role: "writer" }).run();
    const [q1, q2, q3] = [1, 2, 3].map((n) => question(rfp.rfp_id, n));
    const r = (await runOp(ctx, "set_question_owner", { rfp_id: rfp.rfp_id, requirement_ids: [q1.requirement_id, q2.requirement_id], owner_id: maya.person_id })) as { ok: true; correlation_id: string };
    expect(r).toMatchObject({ ok: true, changed: 2 });
    expect(r.correlation_id).toMatch(/^agent\.local:set_question_owner:/);
    const human = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [q3.requirement_id] }, owner_id: maya.person_id, actor_id: "nikki.parker" });
    if (!human.ok) throw new Error(human.error);
    expect(human.correlation_id).toMatch(/^owners-/);
    const events = eventsOf(db, "requirement.owner_assigned");
    expect(events.filter((e) => e.actor_id === "agent.local").map((e) => [e.actor_type, e.correlation_id])).toEqual([
      ["integration", r.correlation_id],
      ["integration", r.correlation_id],
    ]);
    expect(events.find((e) => e.actor_id === "nikki.parker")).toMatchObject({ actor_type: "user", correlation_id: human.correlation_id });
  });
});
