import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { autopilotPlan, BUDGET_USED, firstDraftsSpent, firstDraftsStop } from "./autopilot";
import { enqueueDrafting, requirementsNeedingDraft } from "./batch";

/** D-506: what makes first drafts safe to start without a press. */

function seed(n: number) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const qs = Array.from({ length: n }, (_, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get(),
  );
  const rows = qs.map((q) => ({ r: q.requirement_id, l: "approved", c: null, s: null }));
  db.insert(S.workflow_events).values({ correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows } }).run();
  return { db, rfp, qs };
}

const spent = (db: ReturnType<typeof openDb>, rfp_id: string, correlation_id: string, cost_usd: number) =>
  db
    .insert(S.ai_runs)
    .values({ rfp_id, correlation_id, task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "anthropic", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok", cost_usd })
    .run();

const guess = (db: ReturnType<typeof openDb>, rfp_id: string, requirement_id: string, decision: "pending" | "rejected", decided_by: string | null) =>
  db
    .insert(S.proposed_changes)
    .values({ rfp_id, source: "best_guess", batch_id: "b", target_type: "response_item", target_id: requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision, decided_by, created_by: "draft.writeBestGuess" })
    .run();

const idle = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

describe("first drafts are safe to start on their own (D-506)", () => {
  afterEach(() => {
    delete process.env.AUTOPILOT_CAP_USD;
  });

  it("counts what every earlier first-draft run on the RFP really spent, checks included", async () => {
    process.env.AUTOPILOT_CAP_USD = "1";
    const { db, rfp } = seed(3);
    spent(db, rfp.rfp_id, `autopilot-${rfp.rfp_id}-1`, 0.5);
    spent(db, rfp.rfp_id, `autopilot-${rfp.rfp_id}-2`, 0.3);
    // A person's own run is theirs, not first drafts'.
    spent(db, rfp.rfp_id, `draft-all-${rfp.rfp_id}-3`, 5);
    expect(firstDraftsSpent(db, rfp.rfp_id)).toBeCloseTo(0.8);
    // $0.20 left: one $0.15 draft fits, not two.
    expect(autopilotPlan(db, rfp.rfp_id, 0.15).fits).toBe(1);
    expect(await firstDraftsStop(db, rfp.rfp_id)).toBeNull();
    spent(db, rfp.rfp_id, `autopilot-${rfp.rfp_id}-2`, 0.2);
    expect(await firstDraftsStop(db, rfp.rfp_id)).toBe(BUDGET_USED);
    expect(autopilotPlan(db, rfp.rfp_id, 0.15).fits).toBe(0);
  });

  it("starts one drafting run per RFP: a second start while one is live does nothing", () => {
    const { db, rfp } = seed(2);
    const first = enqueueDrafting(db, idle, rfp.rfp_id, "a", "2 to draft", { limit: 0 });
    expect(first).not.toBeNull();
    expect(enqueueDrafting(db, idle, rfp.rfp_id, "b", "2 to draft")).toBeNull();
    expect(db.select().from(S.jobs).all()).toHaveLength(1);
  });

  it("counts a stopped run as live until it finishes the draft it is on", () => {
    const { db, rfp } = seed(2);
    const now = new Date().toISOString();
    const stopped = db.insert(S.jobs).values({ kind: "drafting", rfp_id: rfp.rfp_id, correlation_id: "a", status: "cancelled", heartbeat_at: now }).returning().get();
    expect(enqueueDrafting(db, idle, rfp.rfp_id, "b", "2 to draft")).toBeNull();
    db.update(S.jobs).set({ finished_at: now }).where(eq(S.jobs.job_id, stopped.job_id)).run();
    expect(enqueueDrafting(db, idle, rfp.rfp_id, "c", "2 to draft", { limit: 0 })).not.toBeNull();
  });

  it("leaves a question alone while a best guess waits on it, or after a person removed one", () => {
    const { db, rfp, qs } = seed(4);
    guess(db, rfp.rfp_id, qs[0].requirement_id, "pending", null);
    guess(db, rfp.rfp_id, qs[1].requirement_id, "rejected", "nikki.parker");
    // Set aside by the system because its answer moved on: the question is open again.
    guess(db, rfp.rfp_id, qs[2].requirement_id, "rejected", "draft.writeBestGuess");
    expect(requirementsNeedingDraft(db, rfp.rfp_id).map((r) => r.requirement_id)).toEqual([qs[2].requirement_id, qs[3].requirement_id]);
  });

  it("keeps a row whose guess a person removed on Read again; a waiting guess moves with its row instead (D-521)", () => {
    const { db, rfp, qs } = seed(3);
    guess(db, rfp.rfp_id, qs[1].requirement_id, "pending", null);
    guess(db, rfp.rfp_id, qs[2].requirement_id, "rejected", "nikki.parker");
    const kept = touchedRequirementIds(db, rfp.rfp_id);
    expect(kept.has(qs[2].requirement_id)).toBe(true);
    expect(kept.has(qs[1].requirement_id)).toBe(false);
    expect(kept.has(qs[0].requirement_id)).toBe(false);
  });
});
