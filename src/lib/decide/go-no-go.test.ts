import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import {
  bid_decisions,
  extracted_fields,
  package_items,
  practice_rfps,
  requirement_gates,
  requirements,
  rfp_opportunities,
  source_references,
  triage_decision_packages,
  zoho_rfp_records,
} from "@/lib/domain/schema";
import { canMakeGoNoGo, goNoGoSummary } from "./go-no-go";

const NOW = new Date("2026-10-09T12:00:00.000Z");
const PACKAGE_AT = "2026-10-08T12:00:00.000Z";
const BEFORE = "2026-10-07T12:00:00.000Z";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({
      rfp_name: "Patient billing services",
      issuer_name: "Unity Health",
      line_of_business: "HCRCM",
      rfx_type: "rfp",
      lifecycle_state: "decision_pending",
      submission_deadline: "2026-10-19T21:00:00.000Z",
      opportunity_owner_id: "nikki.parker",
      estimated_annual_value_usd: 1_200_000,
      value_source: "The buyer's budget line",
      strategic_value: "high",
    })
    .returning()
    .get();
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation", captured_by: "test", storage_reference: "x" })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, item_id: item.package_item_id };
}

function ref(db: Db, item_id: string, locator = "page 14") {
  return db
    .insert(source_references)
    .values({ source_object_type: "package_item", source_object_id: item_id, locator_type: "page", locator_value: locator, captured_by: "test" })
    .returning()
    .get().source_reference_id;
}

function field(db: Db, rfp_id: string, field_name: string, value: string, status: "found" | "conflicting" | "missing" | "human_confirmed", refs: string[] = [], at = BEFORE) {
  db.insert(extracted_fields)
    .values({
      rfp_id,
      field_name,
      extracted_value: value,
      confidence: 0.9,
      status,
      source_reference_ids: refs,
      created_at: at,
      ...(status === "human_confirmed" ? { human_value: value, confirmed_by: "nikki.parker", confirmed_at: at } : {}),
    })
    .run();
}

const cite = (item_id: string, locator = "page 14") => [{ source_object_type: "package_item", source_object_id: item_id, locator_value: locator }];

function addPackage(db: Db, rfp_id: string, item_id: string, over: Partial<typeof triage_decision_packages.$inferInsert> = {}) {
  return db
    .insert(triage_decision_packages)
    .values({
      rfp_id,
      version: 2,
      package_completeness_summary: "Complete.",
      executive_summary: "UNCITED PROSE THE SUMMARY MUST NOT CARRY.",
      gate_summary: {
        classification: "conditional_candidate",
        blockers: [{ text: "Requires a Texas collection agency license.", citations: cite(item_id, "page 3") }],
        conditions: [{ text: "Insurance named in the model's head, no page.", citations: [] }],
      },
      attractiveness_summary: {
        level: "high",
        positive_factors: [
          { text: "Patient billing is TSI's core healthcare work.", citations: cite(item_id) },
          { text: "A factor citing a section name, not a file.", citations: [{ source_object_type: "package_item", source_object_id: "gates", locator_value: "page 1" }] },
          { text: "A factor citing another RFP's file.", citations: cite("0b6f3c1e-1111-4222-8333-944455556666") },
        ],
        concerns: [],
      },
      delivery_feasibility_summary: { level: "moderate", factors: [{ text: "Ten days for 84 questions.", citations: cite(item_id, "Questions!B2") }], days_remaining: 10 },
      risk_summary: { level: "moderate", risks: [{ text: "Pricing is weighted 40%.", citations: cite(item_id, "page 22") }] },
      missing_information: ["Whether the incumbent is rebidding."],
      recommended_decision: "conditional_pursue",
      recommended_support_tier: "white_glove",
      recommendation_confidence: 0.72,
      material_assumptions: ["The license can be obtained before award."],
      required_decision_owner_id: "nikki.parker",
      decision_due_at: "2026-10-10T12:00:00.000Z",
      generated_at: PACKAGE_AT,
      ...over,
    })
    .returning()
    .get();
}

describe("go/no-go summary", () => {
  it("isn't offered until there is a package or a decision (D-169)", () => {
    const { db, rfp_id, item_id } = setup();
    expect(canMakeGoNoGo(db, rfp_id)).toBe(false);
    addPackage(db, rfp_id, item_id);
    expect(canMakeGoNoGo(db, rfp_id)).toBe(true);
  });

  it("leads with the system's suggestion while nobody has decided", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    const s = goNoGoSummary(db, rfp_id, NOW);
    expect(s.headline).toEqual({ state: "suggested", suggested: "conditional_pursue", confidence: "medium", due_at: "2026-10-10T12:00:00.000Z", owner_id: "nikki.parker" });
    expect(s.package).toMatchObject({ version: 2, stale: false });
    expect(s.effort).toMatchObject({ days_left: 11, tier: { value: "white_glove", assigned: false } });
  });

  it("leads with a person's decision, and keeps the suggestion they went against", () => {
    const { db, rfp_id, item_id } = setup();
    const pkg = addPackage(db, rfp_id, item_id);
    db.insert(bid_decisions)
      .values({
        rfp_id,
        decision: "pursue",
        decision_source: "executive_override",
        decision_owner_id: "nikki.parker",
        decided_at: "2026-10-09T09:00:00.000Z",
        rationale: "Strategic account; we hold the license.",
        system_recommendation: "conditional_pursue",
        decision_package_id: pkg.decision_package_id,
        next_action: "Plan",
      })
      .run();
    const s = goNoGoSummary(db, rfp_id, NOW);
    expect(s.headline).toMatchObject({ state: "decided", decision: "pursue", suggested: "conditional_pursue", decided_by: "nikki.parker", rationale: "Strategic account; we hold the license." });
  });

  it("says a no pursue was decided without a package and invents nothing", () => {
    const { db, rfp_id } = setup();
    db.insert(bid_decisions)
      .values({ rfp_id, decision: "no_pursue", decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", rationale: "Outside our footprint.", system_recommendation: "no_pursue", next_action: "Close" })
      .run();
    expect(canMakeGoNoGo(db, rfp_id)).toBe(true);
    const s = goNoGoSummary(db, rfp_id, NOW);
    expect(s.headline).toMatchObject({ state: "decided", decision: "no_pursue", suggested: null });
    expect(s.package).toBeNull();
    expect(s.fit.lines).toEqual([]);
    expect(s.risks.lines).toEqual([]);
    expect(s.open.missing).toEqual([]);
  });

  it("keeps only package lines whose citations resolve, with the file and a readable locator", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    const s = goNoGoSummary(db, rfp_id, NOW);
    expect(s.fit.lines).toEqual([{ kind: "Factor", text: "Patient billing is TSI's core healthcare work.", cites: [{ ev: `chunk:${item_id}:page 14`, label: "page 14", file: "Solicitation.pdf" }] }]);
    expect(s.risks.lines.map((l) => l.kind)).toEqual(["Candidate blocker", "Risk"]);
    expect(s.effort.lines[0]!.cites[0]!.label).toBe("Questions, row 2");
    expect(JSON.stringify(s)).not.toContain("UNCITED PROSE");
  });

  it("shows a field as a fact only when a document backs it or a person confirmed it", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    field(db, rfp_id, "solicitation_number", "RFP-2026-114", "found", [ref(db, item_id, "page 1")]);
    field(db, rfp_id, "contract_term", "Three years", "found");
    field(db, rfp_id, "incumbent", "Acme Recovery", "human_confirmed");
    field(db, rfp_id, "submission_deadline", "Oct 19 or Oct 21", "conflicting");
    const s = goNoGoSummary(db, rfp_id, NOW);
    expect(s.glance.map((f) => [f.key, f.confirmed, f.cites.length])).toEqual([
      ["solicitation_number", false, 1],
      ["incumbent", true, 0],
    ]);
    expect(s.open.fields).toContain("Submission deadline: the documents disagree");
    expect(s.open.fields).toContain("Contract term: read, but no page backs it yet");
    expect(s.open.fields).toContain("Estimated value: not found in the documents");
    expect(s.open.fields.some((f) => f.startsWith("Current provider"))).toBe(false);
  });

  it("carries value with where it came from, the CRM's TCV included", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    db.insert(zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id, tcv_usd: 3_600_000 }).run();
    const s = goNoGoSummary(db, rfp_id, NOW);
    expect(s.value.map((v) => [v.key, v.from])).toEqual([
      ["annual_value", "The buyer's budget line"],
      ["tcv", "The CRM"],
      ["strategic_value", "The RFP's details"],
    ]);
  });

  it("counts open gates and leaves out ones ruled not a gate", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    for (const final_disposition of ["unresolved", "pass", "not_a_gate"] as const) {
      const r = db.insert(requirements).values({ rfp_id, requirement_text: "x", normalized_requirement: "x", category: "licensing", mandatory_level: "mandatory" }).returning().get();
      db.insert(requirement_gates)
        .values({ rfp_id, requirement_id: r.requirement_id, gate_category: "licensing", system_classification: "unresolved", system_rationale: "x", confidence: 0.5, final_disposition })
        .run();
    }
    expect(goNoGoSummary(db, rfp_id, NOW).risks.gates).toEqual({ total: 2, open: 1 });
  });

  it("marks the package stale when a field or gate moved after it was made", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    field(db, rfp_id, "contract_term", "Three years", "human_confirmed", [], "2026-10-09T08:00:00.000Z");
    expect(goNoGoSummary(db, rfp_id, NOW).package?.stale).toBe(true);
  });

  it("says when the RFP is a practice one", () => {
    const { db, rfp_id, item_id } = setup();
    addPackage(db, rfp_id, item_id);
    db.insert(practice_rfps).values({ rfp_id, actor_id: "nikki.parker" }).run();
    expect(goNoGoSummary(db, rfp_id, NOW).rfp.practice).toBe(true);
  });
});
