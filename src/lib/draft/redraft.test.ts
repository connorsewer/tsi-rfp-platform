import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

/**
 * D-595 PR B: Redraft untouched answers. The drafter is stubbed as the current one; which questions are redrafted,
 * what is set aside, and what Undo the redraft puts back are real.
 */

vi.mock("./draft", async (original) => {
  const real = await original<typeof import("./draft")>();
  return {
    ...real,
    draftResponse: vi.fn(async (db: Db, _gateway: unknown, input: { rfp_id: string; requirement_id: string; correlation_id: string }) => {
      if (DECLINE.has(input.requirement_id)) {
        const run = db.insert(S.ai_runs).values({ correlation_id: input.correlation_id, rfp_id: input.rfp_id, task_id: "AI-TASK-009", task_version: "2.0.0", kind: "generate", provider: "openai", model_id: "stub", prompt_hash: input.requirement_id, schema_version: "1", status: "ok", cost_usd: 0.02 }).returning().get();
        db.insert(S.workflow_events).values({ correlation_id: input.correlation_id, rfp_id: input.rfp_id, event_type: "response_item.draft_declined", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "requirement", related_object_id: input.requirement_id, reason: "No draft.", metadata: { ai_run_id: run.ai_run_id } }).run();
        return { status: "skipped", reason: "No draft.", response_item: null, retrieval_snapshot_id: null, ai_run_id: run.ai_run_id, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0.02, input_tokens: 1, output_tokens: 1 };
      }
      DRAFTED.push(input.requirement_id);
      const run = db.insert(S.ai_runs).values({ correlation_id: input.correlation_id, rfp_id: input.rfp_id, task_id: "AI-TASK-009", task_version: "2.0.0", kind: "generate", provider: "openai", model_id: "stub", prompt_hash: input.requirement_id, schema_version: "1", status: "ok", cost_usd: 0.02 }).returning().get();
      const response_item = db.insert(S.response_items).values({ rfp_id: input.rfp_id, requirement_id: input.requirement_id, version: 9, response_text: "New draft.", status: "drafted", ai_run_id: run.ai_run_id }).returning().get();
      db.insert(S.workflow_events).values({ correlation_id: input.correlation_id, rfp_id: input.rfp_id, event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "response_item", related_object_id: response_item.response_item_id, metadata: { requirement_id: input.requirement_id } }).run();
      return { status: "ok", response_item, retrieval_snapshot_id: null, ai_run_id: run.ai_run_id, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0.02, input_tokens: 1, output_tokens: 1 };
    }),
  };
});
vi.mock("./check-answer", () => ({ checkAnswer: vi.fn(async () => ({ citations: { cost_usd: 0 }, governance: { cost_usd: 0 } })), isChecking: () => false }));

const DRAFTED: string[] = [];
const DECLINE = new Set<string>();
const { redraftable, putBackRedrafted, olderDrafter, RULE_DRAFTER } = await import("./redraft");
const { contentRetrievalAndResponseDraftTask } = await import("@/lib/ai-gateway/tasks/content-retrieval-and-response-draft");
const { startRedraft } = await import("./redraft-run");

const WRITER = { actor_id: "writer.one", via: "button" as const, correlation_id: "press-1" };
const idle = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const q = (i: number) => db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get();
  const run = (task_version: string) => db.insert(S.ai_runs).values({ correlation_id: "old", rfp_id: rfp.rfp_id, task_id: "AI-TASK-009", task_version, kind: "generate", provider: "openai", model_id: "stub", prompt_hash: task_version, schema_version: "1", status: "ok", cost_usd: 0.02 }).returning().get().ai_run_id;
  const answer = (requirement_id: string, extra: Partial<typeof S.response_items.$inferInsert> = {}) =>
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id, response_text: "Old draft.", status: "drafted", ai_run_id: run("1.14.0"), ...extra }).run();
  return { db, rfp, q, run, answer };
}

async function finished(db: Db) {
  for (let i = 0; i < 300; i++) {
    const job = db.select().from(S.jobs).all().filter((j) => j.kind === "drafting").at(-1);
    if (job && job.status !== "running" && job.status !== "queued") return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("The run never finished.");
}

describe("Redraft untouched answers (D-595)", () => {
  afterEach(() => {
    DRAFTED.length = 0;
    DECLINE.clear();
  });

  it("compares drafter versions as numbers", () => {
    expect(olderDrafter("1.14.0", "2.0.0")).toBe(true);
    expect(olderDrafter("1.9.0", "1.14.0")).toBe(true);
    expect(olderDrafter("2.0.0", "2.0.0")).toBe(false);
    expect(olderDrafter("10.0.0", "2.0.0")).toBe(false);
  });

  it("measures older against D-595's rule drafter, so a later prompt change redrafts nothing it wrote", () => {
    expect(contentRetrievalAndResponseDraftTask.version).not.toBe(RULE_DRAFTER);
    expect(olderDrafter("2.0.0")).toBe(false);
    expect(olderDrafter(contentRetrievalAndResponseDraftTask.version)).toBe(false);
    expect(olderDrafter("1.14.0")).toBe(true);
  });

  it("redrafts only Signet's untouched older work, sets a waiting guess aside, is safe to press twice, and Undo puts it all back", async () => {
    const { db, rfp, q, run, answer } = seed();
    const [old, declined, edited, approved, commented, guessed, current, copied] = Array.from({ length: 8 }, (_, i) => q(i).requirement_id);
    answer(old);
    db.insert(S.workflow_events).values({ correlation_id: "old", rfp_id: rfp.rfp_id, event_type: "response_item.draft_declined", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "requirement", related_object_id: declined, reason: "No relevant source." }).run();
    answer(edited, { edited_by: "writer.two" });
    answer(approved, { status: "approved" });
    answer(commented);
    db.insert(S.answer_comments).values({ rfp_id: rfp.rfp_id, requirement_id: commented, thread_id: "t1", body: "Check this.", author_id: "writer.one", author_name: "Writer One" }).run();
    db.insert(S.proposed_changes).values({ rfp_id: rfp.rfp_id, source: "best_guess", batch_id: "old", target_type: "response_item", target_id: guessed, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "signet.first_drafts" }).run();
    answer(current, { ai_run_id: run("2.0.0") });
    answer(copied, { ai_run_id: null });

    expect([...redraftable(db, rfp.rfp_id)].sort()).toEqual([old, declined, guessed].sort());
    const started = await startRedraft(db, idle, WRITER, rfp.rfp_id);
    expect(started).toMatchObject({ ok: true, fits: 3 });
    await finished(db);
    expect(DRAFTED.sort()).toEqual([old, declined, guessed].sort());
    const texts = (id: string) => db.select().from(S.response_items).where(eq(S.response_items.requirement_id, id)).all().map((r) => r.response_text);
    expect(texts(old)).toEqual(["New draft."]);
    expect(texts(edited)).toEqual(["Old draft."]);
    expect(db.select().from(S.proposed_changes).get()?.decision).toBe("rejected");

    // Safe to press twice: the current drafter's drafts are not redrafted.
    expect(redraftable(db, rfp.rfp_id).size).toBe(0);

    const back = putBackRedrafted(db, WRITER, rfp.rfp_id);
    expect(back).toMatchObject({ ok: true, back: 3, kept: 0 });
    expect(texts(old)).toEqual(["Old draft."]);
    expect(texts(declined)).toEqual([]);
    expect(texts(guessed)).toEqual([]);
    expect(db.select().from(S.proposed_changes).get()?.decision).toBe("pending");
    expect(putBackRedrafted(db, WRITER, rfp.rfp_id).ok).toBe(false);
  });

  it("keeps a new draft someone changed when the redraft is undone", async () => {
    const { db, rfp, q, answer } = seed();
    const id = q(0).requirement_id;
    answer(id);
    await startRedraft(db, idle, WRITER, rfp.rfp_id);
    await finished(db);
    db.update(S.response_items).set({ edited_by: "writer.two" }).where(eq(S.response_items.requirement_id, id)).run();
    expect(putBackRedrafted(db, WRITER, rfp.rfp_id)).toMatchObject({ ok: true, back: 0, kept: 1 });
    expect(db.select().from(S.response_items).all().map((r) => r.response_text)).toEqual(["New draft."]);
  });

  it("never redrafts a decline by the current drafter, and Undo reaches every run nobody has undone", async () => {
    const { db, rfp, q, run, answer } = seed();
    const [first, again, later] = Array.from({ length: 3 }, (_, i) => q(i).requirement_id);
    answer(first);
    const decline = (id: string, ai_run_id: string) =>
      db.insert(S.workflow_events).values({ correlation_id: "x", rfp_id: rfp.rfp_id, event_type: "response_item.draft_declined", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "requirement", related_object_id: id, reason: "No draft.", metadata: { ai_run_id } }).run();
    decline(again, run("2.0.0"));
    expect([...redraftable(db, rfp.rfp_id)]).toEqual([first]);
    decline(again, run("1.14.0"));
    expect([...redraftable(db, rfp.rfp_id)].sort()).toEqual([first, again].sort());

    await startRedraft(db, idle, WRITER, rfp.rfp_id);
    await finished(db);
    answer(later);
    await startRedraft(db, idle, WRITER, rfp.rfp_id);
    await finished(db);
    expect(putBackRedrafted(db, WRITER, rfp.rfp_id)).toMatchObject({ ok: true, back: 3, kept: 0 });
    const texts = (id: string) => db.select().from(S.response_items).where(eq(S.response_items.requirement_id, id)).all().map((r) => r.response_text);
    expect([texts(first), texts(again), texts(later)]).toEqual([["Old draft."], [], ["Old draft."]]);
    expect(putBackRedrafted(db, WRITER, rfp.rfp_id).ok).toBe(false);
  });

  it("brings the old work straight back where the new drafter declines, and never redrafts that question again", async () => {
    const { db, rfp, q, answer } = seed();
    const [kept, guessed, redrafted] = Array.from({ length: 3 }, (_, i) => q(i).requirement_id);
    answer(kept);
    db.insert(S.proposed_changes).values({ rfp_id: rfp.rfp_id, source: "best_guess", batch_id: "old", target_type: "response_item", target_id: guessed, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "signet.first_drafts" }).run();
    answer(redrafted);
    DECLINE.add(kept).add(guessed);
    await startRedraft(db, idle, WRITER, rfp.rfp_id);
    await finished(db);
    const texts = (id: string) => db.select().from(S.response_items).where(eq(S.response_items.requirement_id, id)).all().map((r) => r.response_text);
    expect([texts(kept), texts(redrafted)]).toEqual([["Old draft."], ["New draft."]]);
    expect(db.select().from(S.proposed_changes).get()?.decision).toBe("pending");
    expect(redraftable(db, rfp.rfp_id).size).toBe(0);
    expect(putBackRedrafted(db, WRITER, rfp.rfp_id)).toMatchObject({ ok: true, back: 1, kept: 0 });
    expect([texts(kept), texts(redrafted)]).toEqual([["Old draft."], ["Old draft."]]);
  });

  it("does not undo a redraft while it is still running", () => {
    const { db, rfp } = seed();
    db.insert(S.jobs).values({ rfp_id: rfp.rfp_id, kind: "drafting", status: "running", correlation_id: "r1", progress_message: "x", payload: { redraft: true } }).run();
    expect(putBackRedrafted(db, WRITER, rfp.rfp_id)).toMatchObject({ ok: false, message: expect.stringContaining("still running") });
  });

  it("redrafts nothing once the RFP is submitted", () => {
    const { db, rfp, q, answer } = seed();
    answer(q(0).requirement_id);
    expect(redraftable(db, rfp.rfp_id).size).toBe(1);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "submitted" }).run();
    expect(redraftable(db, rfp.rfp_id).size).toBe(0);
  });
});
