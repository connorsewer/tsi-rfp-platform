import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, document_chunks, domain_owners, extracted_fields, jobs, package_items, people, portal_checklists, project_milestones, requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { generateDecisionPackage } from "@/lib/decide/package";
import { recordBidDecision } from "@/lib/decide/decision";
import { assignTier } from "@/lib/decide/tier";
import { createDecideStubGateway, stubPackage } from "@/lib/decide/stub-gateway";
import { chainProgress, chainStatus } from "./status";
import { interruptStale, STALE_MS } from "./queue";
import { continueChain, dismissStep, latestStepJob, readLibraryAgainIfOnFile, readyToStart, retryStep, startStep } from "./steps";
import { recordEvent } from "@/lib/domain/events";
import { workingWords } from "./status-words";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { markPackageReady } from "@/lib/extract/run";
import { chargeTo } from "@/lib/domain/charge";
import { teamViewer } from "@/lib/today/viewer";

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
    expect(chainStatus(db, rfp_id, teamViewer()).running?.kind).toBe("decision_package");
    // D-557: the stage bar's poll reads the same line without the acts.
    const { waiting: _waiting, ...line } = chainStatus(db, rfp_id, teamViewer());
    expect(chainProgress(db, rfp_id)).toEqual(line);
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

    // Requirements already there from a finished read: a later inventory (an addendum) doesn't run extraction again.
    db.update(jobs).set({ status: "succeeded" }).where(eq(jobs.job_id, latestStepJob(db, rfp_id, "extraction")!.job_id)).run();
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
    const status = chainStatus(db, rfp_id, teamViewer());
    expect(status.failed?.kind).toBe("tier_recommendation");
    expect(status.failed?.message).toMatch(/tier recommendation/i);
  });

  it("a failure stays on the line until a person retries or dismisses it", async () => {
    const { db, rfp_id, gateway } = setup();
    await generateDecisionPackage(db, gateway, rfp_id, "c1");
    startStep(db, gateway, rfp_id, "tier_recommendation");
    await settle(db, rfp_id);
    const failed = latestStepJob(db, rfp_id, "tier_recommendation")!;
    // A day later it is still there.
    expect(chainStatus(db, rfp_id, teamViewer(), new Date(Date.now() + 86_400_000)).failed?.job_id).toBe(failed.job_id);

    // Retry runs it again; it fails again, so the newer failure is the one on the line.
    expect(retryStep(db, gateway, rfp_id, failed.job_id, "nikki.parker").ok).toBe(true);
    await settle(db, rfp_id);
    const again = latestStepJob(db, rfp_id, "tier_recommendation")!;
    expect(again.job_id).not.toBe(failed.job_id);
    expect(again.payload).toMatchObject({ actor_id: "nikki.parker", after: "retry" });
    // The chain started it, so the system pays for it again; only a run a person started is charged to the one who retries it.
    expect(again.payload.spend_owner).toBeUndefined();
    expect(retryStep(db, gateway, rfp_id, failed.job_id, "nikki.parker").ok).toBe(false);

    expect(dismissStep(db, rfp_id, again.job_id, "nikki.parker").ok).toBe(true);
    expect(chainStatus(db, rfp_id, teamViewer()).failed).toBeNull();
    expect(latestStepJob(db, rfp_id, "tier_recommendation")!.payload).toMatchObject({ dismissed_by: "nikki.parker" });
  });

  it("a first read the site's restart stopped part way starts again, and Retry finishes it (LBWL)", async () => {
    const { db } = setup();
    const gateway = createExtractStubGateway();
    // A CRM record at Triage: its first read wrote rows from some files, then the site restarted.
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "LBWL", issuer_name: "Issuer", lifecycle_state: "decision_pending" }).returning().get().rfp_id;
    const item = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).returning().get();
    db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: "Scope of work", char_count: 13 }).run();
    db.insert(requirements).values({ rfp_id, requirement_text: "Describe your approach.", normalized_requirement: "x", category: "general" }).run();
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const stopped = db.insert(jobs).values({ kind: "extraction", rfp_id, correlation_id: "c", status: "running", attempts: 1, started_at: old, heartbeat_at: old, payload: {} }).returning().get();

    // The restart puts it back in line rather than closing it with "Run it again".
    expect(interruptStale(db, new Date(Date.now() - STALE_MS).toISOString()).resumed.map((r) => r.job_id)).toEqual([stopped.job_id]);

    // Had it been closed, Retry runs it rather than saying it already ran.
    db.update(jobs).set({ status: "failed", error: "The site restarted while this ran. Run it again.", finished_at: new Date().toISOString() }).where(eq(jobs.job_id, stopped.job_id)).run();
    expect(chainStatus(db, rfp_id, teamViewer()).failed?.job_id).toBe(stopped.job_id);
    expect(retryStep(db, gateway, rfp_id, stopped.job_id, "nikki.parker")).toMatchObject({ ok: true });
    await settle(db, rfp_id);
    expect(latestStepJob(db, rfp_id, "extraction")!.status).toBe("succeeded");
    expect(chainStatus(db, rfp_id, teamViewer()).failed?.kind).not.toBe("extraction");
  });

  it("a stopped extraction leaves the line once Read the RFP again has finished since", () => {
    const { db, rfp_id } = setup();
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const stopped = db.insert(jobs).values({ kind: "extraction", rfp_id, correlation_id: "e", status: "failed", error: "The site restarted while this ran. Run it again.", created_at: at(30), finished_at: at(29) }).returning().get();
    expect(chainStatus(db, rfp_id, teamViewer()).failed?.job_id).toBe(stopped.job_id);
    // Read this file read one file only: the stopped read still says so.
    db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "f", status: "succeeded", payload: { package_item_id: "one-file" }, created_at: at(20), finished_at: at(15) }).run();
    expect(chainStatus(db, rfp_id, teamViewer()).failed?.job_id).toBe(stopped.job_id);
    db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "r", status: "succeeded", created_at: at(10), finished_at: at(5) }).run();
    expect(chainStatus(db, rfp_id, teamViewer()).failed).toBeNull();
    // A later Read this file doesn't bring it back.
    db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "g", status: "succeeded", payload: { package_item_id: "one-file" }, created_at: at(4), finished_at: at(3) }).run();
    expect(chainStatus(db, rfp_id, teamViewer()).failed).toBeNull();
  });

  it("drafting runs and answer checks are on the same line", () => {
    const { db, rfp_id } = setup();
    const at = new Date().toISOString();
    db.insert(jobs).values({ kind: "drafting", rfp_id, correlation_id: "d", status: "running", progress: 0.25, progress_message: "3 of 12 drafted", payload: { queued: 12 }, started_at: at, heartbeat_at: at }).run();
    for (const id of ["a", "b"]) db.insert(jobs).values({ kind: "checks", rfp_id, correlation_id: id, status: "queued", payload: { response_item_id: id } }).run();
    const status = chainStatus(db, rfp_id, teamViewer());
    expect(status.drafting).toBe("Drafting 12 answers, 3 done");
    expect(status.checking).toBe(2);
    expect(workingWords(status)).toBe("Drafting 12 answers, 3 done · Checking 2 answers");
    // While the AI works, the line doesn't also point at an act.
    expect(status.waiting).toBeNull();
  });
});

describe("Read the RFP again", () => {
  it("reads the files, fields, requirements and forms again, keeping what a person confirmed", async () => {
    const { db, rfp_id } = setup();
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    const item = db
      .insert(package_items)
      .values({ rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
      .returning()
      .get();
    for (const [ordinal, text] of ["RFP-2026-77 Describe your platform.", "Describe your migration approach."].entries())
      db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal, locator_type: "page", locator_value: `page ${ordinal + 1}`, text, char_count: text.length }).run();
    // The deadline a person confirmed stays as they confirmed it.
    db.update(extracted_fields).set({ status: "human_confirmed", human_value: DEADLINE }).where(eq(extracted_fields.rfp_id, rfp_id)).run();
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-002": { status: "cannot_complete_safely", failure: { reason_code: "stub", message: "stub" }, result: null } } });

    expect(startStep(db, gateway, rfp_id, "reread", { after: "person", actor_id: "nikki.parker" }).ok).toBe(true);
    await settle(db, rfp_id);
    const job = latestStepJob(db, rfp_id, "reread")!;
    expect(job.status).toBe("succeeded");
    expect(job.progress_message).toMatch(/^1 field read\. Read again: /);
    const fields = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).all();
    expect(fields.find((f) => f.field_name === "submission_deadline")).toMatchObject({ status: "human_confirmed", human_value: DEADLINE });
    expect(fields.some((f) => f.field_name === "solicitation_number")).toBe(true);
    const texts = db.select({ t: requirements.requirement_text }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => r.t);
    expect(texts).toContain("Describe your migration approach.");
    const [event] = db.select().from(workflow_events).all().filter((e) => e.event_type === "requirements.reread");
    expect(event).toMatchObject({ actor_id: "nikki.parker" });
  });
});

// The owner fill acts for the person who approved the plan, read again when it runs.
describe("the owner fill runs as a person", () => {
  function drafting() {
    const { db, rfp_id, gateway } = setup();
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    db.update(requirements).set({ kind: "question", category: "legal" }).where(eq(requirements.rfp_id, rfp_id)).run();
    const lee = db.insert(people).values({ name: "Lee Counsel" }).returning().get();
    db.insert(domain_owners).values({ person_id: lee.person_id, domain: "legal", role_type: "primary" }).run();
    const joana = db.insert(people).values({ name: "Joana Neal" }).returning().get();
    const off = db.insert(people).values({ name: "Pat Gone" }).returning().get();
    db.insert(accounts)
      .values([
        { person_id: joana.person_id, actor_id: "joana.neal", role: "writer" },
        { person_id: off.person_id, actor_id: "pat.gone", role: "writer", turned_off_at: "2026-10-01T00:00:00.000Z" },
      ])
      .run();
    return { db, rfp_id, gateway };
  }
  const ownerEventsOf = (db: Db) => db.select().from(workflow_events).all().filter((e) => e.event_type === "requirement.owner_assigned");

  it("an old fill job finishes without setting a Writer (D-302)", async () => {
    const { db, rfp_id, gateway } = drafting();
    expect(startStep(db, gateway, rfp_id, "owner_fill", { actor_id: "joana.neal" }).ok).toBe(true);
    await settle(db, rfp_id);
    expect(latestStepJob(db, rfp_id, "owner_fill")!.status).toBe("succeeded");
    expect(ownerEventsOf(db)).toEqual([]);
  });

  it("charges a run to the person who starts it, with the Ask turn it came from", () => {
    const { db, rfp_id, gateway } = drafting();
    chargeTo({ owner: "joana.neal", via: "ask", turn_id: "turn-1" }, () => startStep(db, gateway, rfp_id, "owner_fill", { actor_id: "joana.neal" }));
    expect(latestStepJob(db, rfp_id, "owner_fill")!.payload).toEqual({ actor_id: "joana.neal", spend_owner: "joana.neal", via: "ask", turn_id: "turn-1" });
  });

  it("charges a run started by a page's button to the person, with no turn, and one the chain starts to the system", () => {
    const { db, rfp_id, gateway } = drafting();
    startStep(db, gateway, rfp_id, "owner_fill", { actor_id: "joana.neal" });
    expect(latestStepJob(db, rfp_id, "owner_fill")!.payload).toEqual({ actor_id: "joana.neal", spend_owner: "joana.neal", via: "button" });
    const other = drafting();
    // Someone else's turn running now isn't the starter's, so it isn't put on the run.
    chargeTo({ owner: "neil.brooks", via: "ask", turn_id: "turn-2" }, () => startStep(other.db, other.gateway, other.rfp_id, "owner_fill", { actor_id: "joana.neal" }));
    expect(latestStepJob(other.db, other.rfp_id, "owner_fill")!.payload).toEqual({ actor_id: "joana.neal", spend_owner: "joana.neal", via: "ask" });
    const chain = drafting();
    startStep(chain.db, chain.gateway, chain.rfp_id, "owner_fill", { after: "tier_assigned" });
    expect(latestStepJob(chain.db, chain.rfp_id, "owner_fill")!.payload).toEqual({ after: "tier_assigned" });
  });

  it("approving the plan starts no fill: a person sets each Writer (D-302)", () => {
    const { db, rfp_id, gateway } = drafting();
    expect(continueChain(db, gateway, rfp_id, "tier_assigned", { actor_id: "joana.neal" })).not.toBe("owner_fill");
    expect(latestStepJob(db, rfp_id, "owner_fill")).toBeFalsy();
  });
});

describe("D-375: the library read again after the rows are read again", () => {
  const onFile = (db: Db, rfp_id: string) =>
    recordEvent(db, { correlation_id: "c", rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "library.coverage", related_object_type: "rfp_opportunity", related_object_id: rfp_id, metadata: { counts: {}, unread: 0, rows: [] } });

  it("is charged to the person whose read of the rows set it off, as a pressed Check library coverage is", () => {
    const { db, rfp_id, gateway } = setup();
    db.update(requirements).set({ kind: "question" }).where(eq(requirements.rfp_id, rfp_id)).run();
    onFile(db, rfp_id);
    chargeTo({ owner: "joana.neal", via: "button" }, () => readLibraryAgainIfOnFile(db, gateway, rfp_id));
    expect(latestStepJob(db, rfp_id, "coverage")?.payload).toMatchObject({ after: "reread", spend_owner: "joana.neal", via: "button" });
  });

  it("is the system's when the system read the rows, and starts nothing when no library read is on file", () => {
    const a = setup();
    readLibraryAgainIfOnFile(a.db, a.gateway, a.rfp_id);
    expect(latestStepJob(a.db, a.rfp_id, "coverage")).toBeFalsy();
    const b = setup();
    onFile(b.db, b.rfp_id);
    readLibraryAgainIfOnFile(b.db, b.gateway, b.rfp_id);
    expect(latestStepJob(b.db, b.rfp_id, "coverage")?.payload).not.toHaveProperty("spend_owner");
  });
});
