import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, extracted_fields, jobs, package_items, portal_checklists, project_milestones, requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { generateDecisionPackage } from "@/lib/decide/package";
import { recordBidDecision } from "@/lib/decide/decision";
import { assignTier } from "@/lib/decide/tier";
import { createDecideStubGateway, stubPackage } from "@/lib/decide/stub-gateway";
import { chainStatus } from "./status";
import { continueChain, latestStepJob, readyToStart, startStep } from "./steps";
import { markPackageReady } from "@/lib/extract/run";

const DEADLINE = "2026-11-20T17:00:00.000Z";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Chain test", issuer_name: "Province of Testing", lifecycle_state: "analysis_in_progress", submission_deadline: DEADLINE, opportunity_owner_id: "nikki.parker" })
    .returning()
    .get();
  const req = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, requirement_text: "Carry $5M liability cover.", normalized_requirement: "x", category: "insurance", mandatory_level: "mandatory" })
    .returning()
    .get();
  db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, gate_category: "insurance", system_classification: "unresolved", system_rationale: "x", confidence: 0.4 }).run();
  db.insert(extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "submission_deadline", extracted_value: DEADLINE, normalized_value: DEADLINE, confidence: 0.9, status: "found" }).run();
  // D-151: the Triage checks are on the record, so the pursue goes through.
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, portal_name: "Testing portal", downloadable_files_checked: true, attested_by: "nikki.parker", attested_at: new Date().toISOString() }).run();
  const base = stubPackage();
  const gateway = createDecideStubGateway({
    outputs: { "AI-TASK-006": { ...base, result: { ...base.result, recommended_decision: "pursue" as const, recommended_support_tier: "standard" as const, recommendation_confidence: 0.7 } } },
  });
  return { db, rfp_id: rfp.rfp_id, gateway };
}

/** Background steps finish on the event loop; wait until none is live. */
async function settle(db: Db, rfp_id: string) {
  for (let i = 0; i < 100; i++) {
    const live = db.select().from(jobs).where(eq(jobs.rfp_id, rfp_id)).all().some((j) => j.status === "running");
    if (!live) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("steps never settled");
}

describe("the AI chain (D-067)", () => {
  it("runs a step as a job, records its result, and refuses to start it twice", async () => {
    const { db, rfp_id, gateway } = setup();
    const first = startStep(db, gateway, rfp_id, "decision_package");
    expect(first.ok).toBe(true);
    expect(startStep(db, gateway, rfp_id, "decision_package")).toEqual({ ok: false, message: "The decision package is already running." });
    expect(chainStatus(db, rfp_id, "nikki.parker").running?.kind).toBe("decision_package");
    await settle(db, rfp_id);
    const job = latestStepJob(db, rfp_id, "decision_package")!;
    expect(job.status).toBe("succeeded");
    expect(job.progress_message).toBe("Decision package version 1 is ready.");
    // A package exists now, so the chain won't start another on its own.
    expect(readyToStart(db, rfp_id, "decision_package")).toBe(false);
  });

  it("the pursue decision starts the tier suggestion; assigning the tier starts the plan; each stops at the next human act", async () => {
    const { db, rfp_id, gateway } = setup();
    await generateDecisionPackage(db, gateway, rfp_id, "c1");
    expect(continueChain(db, gateway, rfp_id, "pursued")).toBeNull();
    recordBidDecision(db, { rfp_id, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", rationale: "Good fit." });
    expect(continueChain(db, gateway, rfp_id, "pursued")).toBe("tier_recommendation");
    await settle(db, rfp_id);
    expect(latestStepJob(db, rfp_id, "tier_recommendation")!.status).toBe("succeeded");
    // Nothing follows the suggestion: a person assigns the tier.
    expect(latestStepJob(db, rfp_id, "plan")).toBeUndefined();

    assignTier(db, { rfp_id, assigned_tier: "standard", assigned_by: "nikki.parker" });
    expect(continueChain(db, gateway, rfp_id, "tier_assigned")).toBe("plan");
    await settle(db, rfp_id);
    expect(db.select().from(project_milestones).where(eq(project_milestones.rfp_id, rfp_id)).all().length).toBeGreaterThan(0);
    // A plan exists, so a second tier assignment wouldn't regenerate it.
    expect(readyToStart(db, rfp_id, "plan")).toBe(false);
  });

  it("extraction opens the library read, and the read opens the decision package (D-069)", async () => {
    const { db, rfp_id, gateway } = setup();
    db.update(requirements).set({ kind: "question" }).where(eq(requirements.rfp_id, rfp_id)).run();
    expect(readyToStart(db, rfp_id, "coverage")).toBe(true);
    expect(continueChain(db, gateway, rfp_id, "extraction")).toBe("coverage");
    await settle(db, rfp_id);
    await settle(db, rfp_id);
    expect(latestStepJob(db, rfp_id, "coverage")?.status).toBe("succeeded");
    expect(readyToStart(db, rfp_id, "coverage")).toBe(false);
    expect(latestStepJob(db, rfp_id, "decision_package")).toBeDefined();
  });

  it("the inventory of files that came in opens extraction, with no attestation (D-151)", async () => {
    const { db, gateway } = setup();
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Fresh", issuer_name: "Issuer", lifecycle_state: "package_acquisition" }).returning().get().rfp_id;
    // Nothing read yet: extraction waits for the files, not for a person.
    expect(readyToStart(db, rfp_id, "extraction")).toBe(false);
    expect(markPackageReady(db, rfp_id, "t", "chain.inventory")).toBe(false);
    const item = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).returning().get();
    db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: "Scope of work", char_count: 13 }).run();

    expect(markPackageReady(db, rfp_id, "t", "chain.inventory")).toBe(true);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state).toBe("package_ready");
    const moved = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).all().find((e) => e.event_type === "rfp.state_changed")!;
    expect([moved.previous_state, moved.new_state, moved.actor_id]).toEqual(["package_acquisition", "package_ready", "chain.inventory"]);
    expect(db.select().from(portal_checklists).where(eq(portal_checklists.rfp_id, rfp_id)).all()).toHaveLength(0);

    expect(continueChain(db, gateway, rfp_id, "inventory")).toBe("extraction");
    await settle(db, rfp_id);
    expect(latestStepJob(db, rfp_id, "extraction")).toBeDefined();

    // Requirements already there: a later inventory (an addendum) doesn't run extraction again.
    db.update(rfp_opportunities).set({ lifecycle_state: "package_ready" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    db.insert(requirements).values({ rfp_id, requirement_text: "x", normalized_requirement: "x", category: "general" }).run();
    expect(continueChain(db, gateway, rfp_id, "inventory")).toBeNull();
  });

  it("a failed step says so on the status line", async () => {
    const { db, rfp_id, gateway } = setup();
    await generateDecisionPackage(db, gateway, rfp_id, "c1");
    // Tier suggestion runs from pursue approved; here it can't, so its job fails with the reason.
    startStep(db, gateway, rfp_id, "tier_recommendation");
    await settle(db, rfp_id);
    const status = chainStatus(db, rfp_id, "nikki.parker");
    expect(status.failed?.kind).toBe("tier_recommendation");
    expect(status.failed?.message).toMatch(/tier recommendation/i);
  });
});
