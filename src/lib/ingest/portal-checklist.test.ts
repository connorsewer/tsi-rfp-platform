import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { attestPackage, canStartExtraction, type PortalChecklistInput } from "./portal-checklist";
import { confirmStageChecks, latestChecklist } from "./stage-checks";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Portal checklist test RFP", issuer_name: "Issuer" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

/** D-151: the Triage attestation is the portal and the downloadable files. */
function triage(overrides: Partial<PortalChecklistInput> = {}): PortalChecklistInput {
  return { portal_name: "SaskTenders", portal_url: "https://sasktenders.ca", downloadable_files_checked: true, known_gaps: [], access_blockers: [], ...overrides };
}

describe("attestPackage no longer moves the lifecycle (D-151)", () => {
  it("records the attestation and leaves package_acquisition alone: reading the files is what makes the package ready", async () => {
    const { db, rfp_id } = setup();
    await attestPackage(db, rfp_id, triage(), "nikki", { correlation_id: "t1" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state).toBe("package_acquisition");
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "rfp.state_changed")).all()).toHaveLength(0);
    const attested = db.select().from(workflow_events).where(eq(workflow_events.event_type, "portal_checklist.attested")).get()!;
    expect(attested.metadata).toMatchObject({ stage: "triage", confirmed: ["portal_named", "downloadable_files_checked"] });
  });

  it("refuses a closed RFP", async () => {
    const { db, rfp_id } = setup();
    db.update(rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    await expect(attestPackage(db, rfp_id, triage(), "nikki", { correlation_id: "t2" })).rejects.toThrow("closed");
  });
});

describe("attestPackage state rule", () => {
  it("any access_blockers -> blocked_access, even when everything else is checked", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, triage({ access_blockers: ["portal login is broken"] }), "nikki", { correlation_id: "c1" });
    expect(state).toBe("blocked_access");
  });

  it("the Triage checks + no known gaps + attested_by -> complete_attested", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, triage(), "nikki", { correlation_id: "c2" });
    expect(state).toBe("complete_attested");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.package_completeness_state).toBe("complete_attested");
  });

  it("a portal RFP with no portal named isn't complete", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, triage({ portal_name: null, portal_url: null }), "nikki", { correlation_id: "c2b" });
    expect(state).toBe("incomplete_unknown");
  });

  it("an email RFP is complete without a portal", async () => {
    const { db, rfp_id } = setup();
    db.update(rfp_opportunities).set({ submission_method: ["email"] }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    const { state } = await attestPackage(db, rfp_id, triage({ portal_name: null, portal_url: null }), "nikki", { correlation_id: "c2c" });
    expect(state).toBe("complete_attested");
  });

  it("refuses an attestation without a named person (BR-008)", async () => {
    const { db, rfp_id } = setup();
    await expect(attestPackage(db, rfp_id, triage(), "  ", { correlation_id: "c3" })).rejects.toThrow("Name the person");
    expect(db.select().from(portal_checklists).all()).toHaveLength(0);
  });

  it("known_gaps non-empty -> incomplete_known", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, triage({ known_gaps: ["missing addendum 2"] }), "nikki", { correlation_id: "c4" });
    expect(state).toBe("incomplete_known");
  });

  it("else -> incomplete_unknown", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, triage({ downloadable_files_checked: false }), "nikki", { correlation_id: "c5" });
    expect(state).toBe("incomplete_unknown");
  });

  it("a corrected submission method lands on the RFP as a details edit", async () => {
    const { db, rfp_id } = setup();
    db.update(rfp_opportunities).set({ submission_method: ["portal"] }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    const { state } = await attestPackage(db, rfp_id, triage({ portal_name: null, portal_url: null, submission_method: ["hard_copy"] }), "nikki", { correlation_id: "c6" });
    expect(state).toBe("complete_attested");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_method).toEqual(["hard_copy"]);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "rfp.details_edited")).get()?.reason).toContain("Triage");
  });

  it("attesting again keeps the later stages' checks: each row carries them forward", async () => {
    const { db, rfp_id } = setup();
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    await attestPackage(db, rfp_id, triage(), "nikki", { correlation_id: "c7" });
    confirmStageChecks(db, { rfp_id, stage: "review", keys: ["q_and_a_checked"], actor_id: "nikki" });
    await attestPackage(db, rfp_id, triage({ known_gaps: ["pricing tab"] }), "nikki", { correlation_id: "c8" });
    const row = latestChecklist(db, rfp_id)!;
    expect(row.q_and_a_checked).toBe(true);
    expect(row.known_gaps).toEqual(["pricing tab"]);
    expect(db.select().from(portal_checklists).all()).toHaveLength(3);
  });
});

describe("canStartExtraction (D-151)", () => {
  it("is true for any open RFP, attested or not, and false once it is closed", () => {
    const { db, rfp_id } = setup();
    expect(canStartExtraction(db, rfp_id)).toBe(true);
    db.update(rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    expect(canStartExtraction(db, rfp_id)).toBe(false);
    expect(canStartExtraction(db, "no-such-rfp")).toBe(false);
  });
});
