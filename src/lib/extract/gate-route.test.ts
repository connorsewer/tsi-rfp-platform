import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { markGate } from "./gate-mark";
import { changeRequirementCategories } from "./edit";
import { exportGates } from "./gates-export";
import { gateGroup } from "./expert-groups";
import { requirementsView } from "./requirements-view";
import { suggestedDepartment } from "@/lib/people/department-asks";
import { activeDepartments } from "@/lib/people/departments";

/**
 * D-578 day-one test: one routing rule. A gate Signet suggested and a gate a person made, on rows of the same category
 * with no expert chosen, go to the same group and the same suggested department, whatever the gate's own category says.
 * Choosing a department as a row's Expert moves its gate's group; nothing else does.
 */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "writer.one", name: "Writer One" }, { person_id: "admin.one", name: "Admin One" }]).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Example County", lifecycle_state: "package_ready" }).returning().get();
  const row = (ordinal: number, text: string) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: `${ordinal}`, category: "security", kind: "instruction", mandatory_level: "mandatory", requirement_text: text, normalized_requirement: text }).returning().get();
  const signet = row(1, "The vendor will protect client records under its written security controls.");
  const person = row(2, "The vendor will report any misuse of client records within two business days.");
  // Signet's model writes its own words for a category; a person-made gate takes the row's.
  db.insert(S.requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: signet.requirement_id, gate_category: "contract and legal review", system_classification: "unresolved", system_rationale: "Needs review.", confidence: 0.7 }).run();
  expect(markGate(db, { rfp_id: rfp.rfp_id, requirement_id: person.requirement_id, actor_id: "writer.one" }).ok).toBe(true);
  return { db, rfp_id: rfp.rfp_id, signet, person };
}

describe("one routing rule for a gate (D-578)", () => {
  it("routes a Signet gate and a person's gate on rows of one category the same way", () => {
    const { db, rfp_id } = setup();
    const [a, b] = exportGates(db, rfp_id);
    expect([a.group, b.group]).toEqual(["it", "it"]);
    const it_ = activeDepartments(db).find((d) => d.key === "it")!;
    expect(suggestedDepartment(db, "security")?.department_id).toBe(it_.department_id);
  });

  it("a department chosen as the row's Expert decides its gate's group", () => {
    const { db, rfp_id, signet } = setup();
    const finance = activeDepartments(db).find((d) => d.key === "finance")!;
    db.update(S.requirements).set({ expert_department_id: finance.department_id, expert_set_by: "writer.one" }).run();
    const keyOf = (id: string) => activeDepartments(db).find((d) => d.department_id === id)?.key;
    const rows = requirementsView(db, rfp_id).rows;
    const r = rows.find((x) => x.id === signet.requirement_id)!;
    expect(gateGroup(r, keyOf)).toBe("finance");
    expect(exportGates(db, rfp_id).map((g) => g.group)).toEqual(["finance", "finance"]);
  });

  it("a category a person sets on the rows is the one the export shows, and Other stays Other", () => {
    const { db, rfp_id, signet, person } = setup();
    db.update(S.requirements).set({ category: "eligibility" }).run();
    const r = changeRequirementCategories(db, { rfp_id, requirement_ids: [signet.requirement_id, person.requirement_id], category: "other", actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, message: "Set 2 rows to Other." });
    expect(exportGates(db, rfp_id).map((g) => [g.category, g.group])).toEqual([
      ["Other", "other"],
      ["Other", "other"],
    ]);
    expect(changeRequirementCategories(db, { rfp_id, requirement_ids: [person.requirement_id], category: "nonsense", actor_id: "writer.one" }).ok).toBe(false);
  });

  it("no routing path reads a gate's own category", () => {
    for (const f of ["src/lib/extract/expert-groups.ts", "src/lib/people/department-asks.ts", "src/lib/review/gate-ask.ts", "src/lib/review/expert-document.ts", "src/lib/facts/propose.ts", "src/components/extract/requirements-view.tsx"]) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/gate_category|gate!?\??\.category\b/);
    }
  });
});

describe("gateRouteWords (D-578)", () => {
  const dept = (g: string) => ({ it: "IT", finance: "Finance" })[g as "it"];
  it("names who a gate goes to and what decided it, with names and no pronouns", async () => {
    const { gateRouteWords } = await import("./expert-groups");
    expect(gateRouteWords({ category: "security", expert: { kind: "person", id: "p", name: "Alex Rivera", area: "Information security", suggested: true } }, dept)).toBe("Goes to Alex Rivera because the row is about Information security.");
    expect(gateRouteWords({ category: "security", expert: { kind: "person", id: "p", name: "Alex Rivera", area: null, suggested: false } }, dept)).toBe("Goes to Alex Rivera, the expert chosen for this row.");
    expect(gateRouteWords({ category: "pricing", expert: { kind: "department", id: "d", name: "Finance", area: null, suggested: false } }, dept)).toBe("Goes to Finance department, the expert chosen for this row.");
    expect(gateRouteWords({ category: "security", expert: null }, dept)).toBe("Goes to IT department because the row's category is Security.");
    expect(gateRouteWords({ category: "general", expert: null }, dept)).toBeNull();
  });
});
