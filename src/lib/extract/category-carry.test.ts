import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { applyCategoryCarry, planCategoryCarry } from "./category-carry";
import { changeRequirementCategories } from "./edit";

function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "writer.one", name: "Writer One" }, { person_id: "admin.one", name: "Admin One" }]).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Example County" }).returning().get();
  const row = (ordinal: number, category: string) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: `2.${ordinal}`, category, kind: "instruction", mandatory_level: "mandatory", requirement_text: `Rule ${ordinal}.`, normalized_requirement: `Rule ${ordinal}.` }).returning().get();
  const gate = (r: { requirement_id: string }, gate_category: string, by: "user" | "system", how: "added" | "changed" = "added") => {
    const g = db.insert(S.requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, gate_category, system_classification: "unresolved", system_rationale: "x", confidence: 0.5 }).returning().get();
    recordEvent(db, {
      rfp_id: rfp.rfp_id,
      correlation_id: "c",
      event_type: how === "added" ? "requirement_gate.added" : "requirement_gate.category_changed",
      actor_type: by,
      actor_id: by === "user" ? "writer.one" : "signet",
      related_object_type: "requirement_gate",
      related_object_id: g.gate_id,
      metadata: how === "added" ? { gate_category } : { before: "compliance", after: gate_category },
    });
    return g;
  };
  return { db, rfp_id: rfp.rfp_id, row, gate };
}

describe("carry a person's gate category to the row (D-578)", () => {
  it("moves a person's pick onto the row, once, and leaves Signet's words and settled rows alone", () => {
    const { db, rfp_id, row, gate } = setup();
    const picked = row(1, "eligibility");
    gate(picked, "other", "user");
    const changed = row(2, "compliance");
    gate(changed, "insurance", "user", "changed");
    const signets = row(3, "security");
    gate(signets, "security privacy and legal review", "system");
    const same = row(4, "pricing");
    gate(same, "pricing", "user");
    const later = row(5, "legal");
    gate(later, "finance", "user");
    changeRequirementCategories(db, { rfp_id, requirement_ids: [later.requirement_id], category: "staffing", actor_id: "writer.one" });

    const plan = planCategoryCarry(db);
    expect(plan.map((c) => [c.label, c.from, c.to])).toEqual([
      ["2.1", "eligibility", "other"],
      ["2.2", "compliance", "insurance"],
    ]);
    expect(applyCategoryCarry(db, plan, { actor_type: "user", actor_id: "admin.one" })).toEqual({ written: 2, skipped: 0 });
    const cat = (id: string) => db.select().from(S.requirements).all().find((r) => r.requirement_id === id)!.category;
    expect([cat(picked.requirement_id), cat(changed.requirement_id), cat(signets.requirement_id), cat(later.requirement_id)]).toEqual(["other", "insurance", "security", "staffing"]);
    expect(planCategoryCarry(db)).toEqual([]);
  });
});
