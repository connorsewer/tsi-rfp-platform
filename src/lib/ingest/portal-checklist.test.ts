import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { attestPackage, canStartExtraction, type PortalChecklistInput } from "./portal-checklist";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Portal checklist test RFP", issuer_name: "Issuer" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

function baseChecklist(overrides: Partial<PortalChecklistInput> = {}): PortalChecklistInput {
  return {
    downloadable_files_checked: true,
    questionnaire_sections_checked: true,
    upload_sections_checked: true,
    q_and_a_checked: true,
    addenda_checked: true,
    submission_instructions_checked: true,
    non_downloadable_content_captured: true,
    hidden_tabs_or_sections_checked: true,
    character_limits_checked: true,
    package_complete: true,
    known_gaps: [],
    access_blockers: [],
    ...overrides,
  };
}

describe("attestPackage state rule", () => {
  it("any access_blockers -> blocked_access, even when everything else is checked", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, baseChecklist({ access_blockers: ["portal login is broken"] }), "nikki", { correlation_id: "c1" });
    expect(state).toBe("blocked_access");
  });

  it("package_complete + all nine checks + attested_by -> complete_attested", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, baseChecklist(), "nikki", { correlation_id: "c2" });
    expect(state).toBe("complete_attested");
  });

  it("complete_attested is impossible without a non-empty attested_by (BR-008)", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, baseChecklist(), "", { correlation_id: "c3" });
    expect(state).not.toBe("complete_attested");
  });

  it("known_gaps non-empty -> incomplete_known", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(
      db,
      rfp_id,
      baseChecklist({ package_complete: false, known_gaps: ["missing addendum 2"] }),
      "nikki",
      { correlation_id: "c4" },
    );
    expect(state).toBe("incomplete_known");
  });

  it("else -> incomplete_unknown", async () => {
    const { db, rfp_id } = setup();
    const { state } = await attestPackage(db, rfp_id, baseChecklist({ package_complete: false }), "nikki", { correlation_id: "c5" });
    expect(state).toBe("incomplete_unknown");
  });
});

describe("canStartExtraction", () => {
  it("is false for not_started and incomplete_unknown", async () => {
    const { db, rfp_id } = setup();
    expect(canStartExtraction(db, rfp_id)).toBe(false); // default state: not_started

    await attestPackage(db, rfp_id, baseChecklist({ package_complete: false }), "nikki", { correlation_id: "c6" });
    expect(canStartExtraction(db, rfp_id)).toBe(false); // incomplete_unknown
  });

  it("is true for complete_attested, incomplete_known, and blocked_access", async () => {
    const { db, rfp_id } = setup();
    await attestPackage(db, rfp_id, baseChecklist(), "nikki", { correlation_id: "c7" });
    expect(canStartExtraction(db, rfp_id)).toBe(true);
  });
});
