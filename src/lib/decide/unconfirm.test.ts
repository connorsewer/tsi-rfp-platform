import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { extracted_fields, jobs, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { draftingRefusal } from "@/lib/draft/draft";
import { DRAFTING_KIND } from "@/lib/extract/jobs";
import { transition } from "./context";
import { confirmTierAndPlan, generatePlan, setTier } from "./plan";
import { recordBidDecision } from "./decision";
import { generateDecisionPackage } from "./package";
import { createDecideStubGateway, stubPackage } from "./stub-gateway";
import { assignTier, currentTierAssignment, tierHistory } from "./tier";
import { tagConfirmJob, unconfirmTierAndPlan } from "./unconfirm";

/**
 * D-558. Undo of Confirm tier and plan (plan_unconfirm): the state, the next action and the tier go back to what
 * the confirm found; drafts, the kick-off record and a tier set since stay; the job the confirm started is cancelled
 * while it waits and left to finish once it runs.
 */
async function pursued() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Undo test", issuer_name: "Province of Testing", lifecycle_state: "analysis_in_progress", submission_deadline: "2026-12-20T17:00:00.000Z", opportunity_owner_id: "nikki.parker", estimated_annual_value_usd: 2_000_000 })
    .returning()
    .get();
  const DEADLINE = "2026-12-20T17:00:00.000Z";
  db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe your security program.", normalized_requirement: "describe your security program.", category: "security", mandatory_level: "scored" }).run();
  db.insert(extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "submission_deadline", extracted_value: DEADLINE, normalized_value: DEADLINE, confidence: 0.9, status: "found", confirmed_by: "nikki.parker", confirmed_at: new Date().toISOString() }).run();
  const base = stubPackage();
  const gateway = createDecideStubGateway({ outputs: { "AI-TASK-006": { ...base, result: { ...base.result, recommended_decision: "pursue" as const, recommended_support_tier: "standard" as const } } } });
  await generateDecisionPackage(db, gateway, rfp.rfp_id, "c1");
  recordBidDecision(db, { rfp_id: rfp.rfp_id, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", rationale: "Good fit." });
  return { db, rfp_id: rfp.rfp_id, gateway };
}

const row = (db: Db, rfp_id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
const kinds = (db: Db, rfp_id: string) => db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).all().map((e) => e.event_type);
const job = (db: Db, rfp_id: string, kind: string, status: "queued" | "running", confirmed: string) => {
  const j = db.insert(jobs).values({ kind, rfp_id, correlation_id: `${kind}-${rfp_id}`, status }).returning().get();
  tagConfirmJob(db, j.job_id, confirmed);
  return j.job_id;
};
const status = (db: Db, job_id: string) => db.select().from(jobs).where(eq(jobs.job_id, job_id)).get()!.status;

describe("Undo of Confirm tier and plan (D-558)", () => {
  it("from pursue approved: the state, the next action and the tier go back, and drafts written since stay", async () => {
    const { db, rfp_id } = await pursued();
    const before = row(db, rfp_id);
    const r = confirmTierAndPlan(db, { rfp_id, tier: "standard", confirmed_by: "nikki.parker" });
    expect(r.status).toBe("approved");
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "drafting", support_tier: "standard" });
    recordEvent(db, { correlation_id: "run", rfp_id, event_type: "response_item.drafted", actor_type: "system", actor_id: "draft", metadata: {} });

    const undo = unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" });
    expect(undo).toEqual({ ok: true, message: "The RFP is back at Plan & assign. The 1 answer drafted since stays as it is." });
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "pursue_approved", support_tier: null, next_action: before.next_action, next_action_due_at: before.next_action_due_at });
    // The assignment stays as history, out of force.
    expect(currentTierAssignment(db, rfp_id)).toBeNull();
    expect(tierHistory(db, rfp_id)).toHaveLength(0);
    expect(kinds(db, rfp_id)).toEqual(expect.arrayContaining(["support_tier.withdrawn", "plan.unconfirmed", "kickoff.waived"]));
    // Nothing is left to undo; confirming again is the way forward, with its own Undo.
    expect(unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" })).toEqual({ ok: false, message: "There is no Confirm tier and plan to undo on this RFP." });
    expect(confirmTierAndPlan(db, { rfp_id, tier: "standard", confirmed_by: "nikki.parker" }).status).toBe("approved");
    expect(unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(row(db, rfp_id).lifecycle_state).toBe("pursue_approved");
  });

  it("from tier assigned with the same tier: only the state goes back, and the tier recorded before stays", async () => {
    const { db, rfp_id } = await pursued();
    assignTier(db, { rfp_id, assigned_tier: "standard", assigned_by: "nikki.parker" });
    const first = currentTierAssignment(db, rfp_id)!;
    expect(confirmTierAndPlan(db, { rfp_id, tier: "standard", confirmed_by: "nikki.parker" })).toMatchObject({ status: "approved", tier: null });
    expect(unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "tier_assigned", support_tier: "standard", next_action: "Confirm the plan", next_action_due_at: null });
    expect(currentTierAssignment(db, rfp_id)?.support_tier_assignment_id).toBe(first.support_tier_assignment_id);
    expect(kinds(db, rfp_id)).not.toContain("support_tier.withdrawn");
  });

  it("from tier assigned with a changed tier: the earlier tier is the one in force again", async () => {
    const { db, rfp_id } = await pursued();
    assignTier(db, { rfp_id, assigned_tier: "standard", assigned_by: "nikki.parker" });
    // No plan drafted, so a changed tier is confirmed with the plan at once.
    expect(confirmTierAndPlan(db, { rfp_id, tier: "white_glove", confirmed_by: "nikki.parker" }).status).toBe("approved");
    expect(unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "tier_assigned", support_tier: "standard" });
    expect(tierHistory(db, rfp_id).map((t) => t.assigned_tier)).toEqual(["standard"]);
  });

  it("a replan: the tier is taken back, a waiting redraw is cancelled, and a redraw that lands later does no harm", async () => {
    const { db, rfp_id, gateway } = await pursued();
    expect(await generatePlan(db, gateway, rfp_id, "c2")).toMatchObject({ status: "ok" });
    const r = confirmTierAndPlan(db, { rfp_id, tier: "white_glove", confirmed_by: "nikki.parker", override_reason: "Sponsor." });
    expect(r.status).toBe("replan");
    const waiting = job(db, rfp_id, "plan", "queued", r.confirmed_event_id);

    expect(unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" })).toEqual({ ok: true, message: "The tier is taken back." });
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "pursue_approved", support_tier: null });
    expect(status(db, waiting)).toBe("cancelled");
    // A redraw that was already running lands on a pursued RFP: the plan waits for the next confirm.
    expect((await generatePlan(db, gateway, rfp_id, "c3")).status).toBe("ok");
    expect(row(db, rfp_id).lifecycle_state).toBe("pursue_approved");
  });

  it("cancels the first drafts the confirm queued, lets a running run finish, and touches no other job", async () => {
    const { db, rfp_id } = await pursued();
    const r = confirmTierAndPlan(db, { rfp_id, tier: "standard", confirmed_by: "nikki.parker" });
    const queued = job(db, rfp_id, DRAFTING_KIND, "queued", r.confirmed_event_id);
    const running = job(db, rfp_id, DRAFTING_KIND, "running", r.confirmed_event_id);
    const other = db.insert(jobs).values({ kind: DRAFTING_KIND, rfp_id, correlation_id: "a-person", status: "queued" }).returning().get().job_id;

    const undo = unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" });
    expect(undo.message).toContain("Work already running finishes, and what it writes stays.");
    expect([status(db, queued), status(db, running), status(db, other)]).toEqual(["cancelled", "running", "queued"]);
    // The running run may keep drafting at Plan & assign: its drafts stay as drafts.
    expect(draftingRefusal(db, rfp_id)).toBeNull();
  });

  it("refuses in one sentence once the RFP has moved on to Review", async () => {
    const { db, rfp_id } = await pursued();
    confirmTierAndPlan(db, { rfp_id, tier: "standard", confirmed_by: "nikki.parker" });
    transition(db, { rfp_id, from: "drafting", to: "owner_review", correlation_id: "c", actor_id: "nikki.parker", actor_type: "user", reason: "Ready." });
    expect(unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" })).toEqual({ ok: false, message: "The RFP has moved on to Review since. Set the tier from Plan & assign." });
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "owner_review", support_tier: "standard" });
  });

  it("after a tier set since: the state goes back and that person's tier stays", async () => {
    const { db, rfp_id } = await pursued();
    confirmTierAndPlan(db, { rfp_id, tier: "standard", confirmed_by: "nikki.parker" });
    setTier(db, { rfp_id, tier: "white_glove", set_by: "nikki.parker", override_reason: "Sponsor." });
    const undo = unconfirmTierAndPlan(db, { rfp_id, actor_id: "nikki.parker" });
    expect(undo).toEqual({ ok: true, message: "The RFP is back at Plan & assign. The tier stays as it was set since." });
    expect(row(db, rfp_id)).toMatchObject({ lifecycle_state: "pursue_approved", support_tier: "white_glove" });
    expect(currentTierAssignment(db, rfp_id)).toMatchObject({ assigned_tier: "white_glove", assigned_by: "nikki.parker" });
  });
});
