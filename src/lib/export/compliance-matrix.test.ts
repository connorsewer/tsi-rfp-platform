import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { complianceMatrix, complianceWorkbook, confirmInstruction } from "./compliance-matrix";
import { signOffFinalQa } from "./final-qa";
import { submissionChecklist } from "./submission";

afterEach(() => vi.unstubAllEnvs());

const NIKKI = "nikki.parker";

/** D-151: every stage's portal checks confirmed, so the gates under test are the only ones in the way. */
const ALL_CHECKS = {
  portal_name: "Testing portal",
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
  attested_by: "nikki.parker",
  attested_at: "2026-09-01T00:00:00.000Z",
};

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Matrix RFP", issuer_name: "I", lifecycle_state: "final_qa" }).returning().get();
  db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, ...ALL_CHECKS }).run();
  const req = (label: string, over: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: Number(label.replace(".", "")), source_label: label, requirement_text: `Requirement ${label}`, normalized_requirement: label, category: "general", mandatory_level: "mandatory", ...over }).returning().get();
  const q1 = req("1.01", { answer_slot: { sheet: "Appendix E", cell: "F12" } });
  const q2 = req("1.02", { character_limit: 10 });
  const optional = req("1.03", { mandatory_level: "scored" });
  const gated = req("2.01", { kind: "instruction" });
  const plain = req("2.02", { kind: "instruction" });
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI }).run();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, response_text: "Much too long for ten.", status: "approved" }).run();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: optional.requirement_id, response_text: "Sure.", status: "approved" }).run();
  db.insert(S.requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: gated.requirement_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "r", confidence: 0.9, final_disposition: "pass", decided_by: NIKKI }).run();
  db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of Insurance" }).run();
  return { db, rfp, q1, q2, optional, gated, plain };
}

describe("compliance matrix", () => {
  it("lists every mandatory requirement and document with where it is met, and what's still open", () => {
    const { db, rfp } = seed();
    const m = complianceMatrix(db, rfp.rfp_id);
    expect(m.rows.map((r) => [r.ref, r.type, r.where, r.state, r.note, r.limit])).toEqual([
      ["1.01", "Question", "Appendix E, cell F12", "met", "Approved by Nikki Parker", null],
      ["1.02", "Question", "Answer 1.02", "issue", "12 characters over the limit", "10 characters"],
      ["2.01", "Instruction", "Triage › Requirements", "met", "gate passed, Nikki Parker", null],
      ["2.02", "Instruction", "Not yet shown", "open", "Nobody has confirmed how the response meets it", null],
      ["Doc", "Document", "Not provided", "open", "Not provided", null],
    ]);
    expect(m.met).toBe(2);
    expect(m.blocking.map((r) => r.ref)).toEqual(["1.02", "2.02"]);
  });

  it("blocks final QA sign-off and the checklist until every mandatory row is met", () => {
    // The old way (FINAL_QA_START=press): a person starts final QA, and the start and the sign-off check. D-528's way is in final-qa-start.test.ts.
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp, q2, plain } = seed();
    const signOff = () => signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: "Checked." });
    const refused = signOff();
    expect(refused).toEqual({ ok: false, error: "The list of mandatory requirements has 2 open rows (1.02, 2.02). Close them, then sign off." });
    expect(submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "compliance_matrix")).toMatchObject({ ok: false, blocking: true });

    db.update(S.response_items).set({ response_text: "Fits now." }).where(eq(S.response_items.requirement_id, q2.requirement_id)).run();
    expect(confirmInstruction(db, { rfp_id: rfp.rfp_id, requirement_id: plain.requirement_id, how: "", actor_id: NIKKI }).ok).toBe(false);
    expect(confirmInstruction(db, { rfp_id: rfp.rfp_id, requirement_id: plain.requirement_id, how: "Cover letter, page 2", actor_id: NIKKI }).ok).toBe(true);
    const row = complianceMatrix(db, rfp.rfp_id).rows.find((r) => r.ref === "2.02")!;
    expect(row).toMatchObject({ state: "met", where: "Cover letter, page 2", note: "Confirmed by Nikki Parker" });
    expect(signOff().ok).toBe(true);
  });

  it("downloads as a one-sheet workbook", async () => {
    const { db, rfp } = seed();
    const { buffer, name } = await complianceWorkbook(db, rfp.rfp_id);
    expect(name).toBe("Matrix RFP - Mandatory requirements.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Mandatory requirements")!;
    expect(ws.getRow(1).values).toEqual([undefined, "Ref", "Requirement", "Type", "Where it is met", "Limit", "Status", "Note"]);
    expect(ws.rowCount).toBe(6);
    expect(ws.getRow(3).getCell(6).value).toBe("Problem");
  });
});
