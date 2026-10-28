import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { requirementsView } from "@/lib/extract/requirements-view";
import { rfpAssignments } from "./assignments";

type Kind = (typeof S.requirements.$inferInsert)["kind"];
type Status = (typeof S.requirements.$inferInsert)["status"];

// D-205: an instruction routed in Triage shows on Plan's Who works on it and on its own row, with no second store.
describe("owners on instruction rows", () => {
  function seed() {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Owners RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
    const dani = db.insert(S.people).values({ name: "Dani Smathers" }).returning().get();
    const row = (ordinal: number, kind: Kind, text: string, owner: string | null, status: Status = "unreviewed") =>
      db
        .insert(S.requirements)
        .values({ rfp_id: rfp.rfp_id, ordinal, kind, requirement_text: text, normalized_requirement: text, category: "other", proposed_domain_owner_id: owner, status, heading_level: kind === "heading" ? 1 : null })
        .returning()
        .get();
    const question = row(0, "question", "Describe your security.", dani.person_id);
    const taxes = row(1, "instruction", "The vendor pays all taxes.", dani.person_id);
    row(2, "instruction", "A removed line.", dani.person_id, "not_applicable");
    const heading = row(3, "heading", "Pricing", dani.person_id);
    return { db, rfp, dani, question, taxes, heading };
  }

  it("counts the instructions a person confirms beside the questions they write", () => {
    const { db, rfp, dani } = seed();
    const load = rfpAssignments(db, rfp.rfp_id);
    expect(load.people).toEqual([expect.objectContaining({ person_id: dani.person_id, questions: 1, confirms: 1 })]);
    expect(load.questions).toBe(1);
  });

  it("names the owner on a question and an instruction, never on a heading", () => {
    const { db, rfp, question, taxes, heading } = seed();
    const rows = new Map(requirementsView(db, rfp.rfp_id).rows.map((r) => [r.id, r.owner] as const));
    expect(rows.get(question.requirement_id)).toMatchObject({ name: "Dani Smathers" });
    expect(rows.get(taxes.requirement_id)).toMatchObject({ name: "Dani Smathers" });
    expect(rows.get(heading.requirement_id)).toBeNull();
  });
});
