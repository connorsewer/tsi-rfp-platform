import { packageProposal } from "./package-zip";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, document_passages, package_items, portal_checklists, required_artifacts, requirement_gates, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { latestResponses } from "@/lib/domain/latest-version";
import { exportBuyerDocx } from "./docx";
import { fillQuestionnaire, READ_AGAIN, READ_AGAIN_ROW } from "./xlsx-fill";
import { crmCsv, crmPreview } from "./crm";
import { authorizeSubmission, confirmNoArtifacts, mismatchResolution, recordOutcome, recordReceipt, resolveOutcomeMismatch, submissionChecklist } from "./submission";
import { exportDir, lastEvent } from "./paths";
import { markReminder } from "./reminders";
import { signOffFinalQa } from "./final-qa";
import { csvCell } from "./csv";
import { confirmStageChecks } from "@/lib/ingest/stage-checks";
import { recordEvent } from "@/lib/domain/events";
import { policy } from "@/config/policy";
import { answersWorkingCopy } from "./word";
import { exportPage } from "./export-page";
import { exportView } from "@/lib/ask/views/export";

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

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsi-export-"));
const madeDirs: string[] = [];

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const dir of madeDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A two-sheet questionnaire with real styles, so the fill has something to preserve. */
async function questionnaireFile(name: string): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Privacy & Security");
  sheet.addRow(["ID", "Mandatory Requirements", "Proponent Response (Yes/No)", "Proponent Substantiation"]);
  sheet.addRow(["4.01", "Role based access control.", "", ""]);
  sheet.addRow(["4.02", "Multi factor authentication.", "", ""]);
  sheet.addRow(["4.03", "Encryption at rest.", "", ""]);
  sheet.getRow(1).font = { bold: true, name: "Arial", size: 12 };
  sheet.getCell("D2").font = { name: "Arial", size: 11, italic: true };
  sheet.getCell("D2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECF4FE" } };
  workbook.addWorksheet("Cover").addRow(["Do not touch this."]);
  const file = path.join(tmp, name);
  await workbook.xlsx.writeFile(file);
  return file;
}

/** The package row's checksum of a stored file, as the store writes it. */
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** D-151: with no checks seeded, the Review checks come first, then the sign-off. */
function signOffFinalQaAfterReview(db: Db, rfp_id: string) {
  confirmStageChecks(db, { rfp_id, stage: "review", keys: ["q_and_a_checked", "addenda_checked", "non_downloadable_content_captured", "hidden_tabs_or_sections_checked", "character_limits_checked"], actor_id: "nikki.parker" });
  signOff(db, rfp_id);
}

/** The seeded RFP sits at final_qa with every question approved, so a sign-off is all it needs. */
function signOff(db: Db, rfp_id: string) {
  const r = signOffFinalQa(db, { rfp_id, signed_off_by: "nikki.parker", note: "Read every answer against the questionnaire." });
  if (!r.ok) throw new Error(r.error);
}

interface SeedAnswer {
  text: string;
  status?: "approved" | "needs_domain_review" | "not_started";
  slot?: { sheet: string; cell: string; checksum?: string } | null;
  /** The requirement's words; "Requirement <i>" when not given. */
  question?: string;
  response_type?: "narrative" | "yes_no";
}

/** The checks ran on this version (the checklist wants every approved answer checked). */
function markChecked(db: Db, rfp_id: string, response_item_id: string) {
  recordEvent(db, { correlation_id: "test", rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: response_item_id });
}

function seed(answers: SeedAnswer[], extra: { pricing?: boolean; signed?: boolean; artifacts?: Array<{ name: string; provided: boolean }>; checks?: boolean } = {}) {
  const db: Db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Export test RFP", issuer_name: "Province of Testing", lifecycle_state: "final_qa", support_tier: "white_glove", submission_deadline: "2099-01-01T00:00:00.000Z" })
    .returning()
    .get();
  if (extra.checks !== false) db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, ...ALL_CHECKS }).run();
  const source = db
    .insert(content_items)
    .values({ title: "Access control policy", content_type: "policy_or_control", content_text_or_reference: "RBAC everywhere.", content_hash: "h1", trust_status: "approved_trusted", origin: "library_doc" })
    .returning()
    .get();

  answers.forEach((answer, i) => {
    const requirement = db
      .insert(requirements)
      .values({
        rfp_id: rfp.rfp_id,
        ordinal: i,
        requirement_text: answer.question ?? `Requirement ${i}`,
        normalized_requirement: `requirement ${i}`,
        category: "security",
        source_label: `Q${i}`,
        response_type: answer.response_type ?? "narrative",
        answer_slot: answer.slot ?? null,
      })
      .returning()
      .get();
    const item = db
      .insert(response_items)
      .values({
        rfp_id: rfp.rfp_id,
        requirement_id: requirement.requirement_id,
        response_text: answer.text,
        status: answer.status ?? "approved",
        source_content_item_ids: [source.content_item_id],
        confidence_profile: PROFILE,
        governance_flags: [
          { kind: "citation_check", verdict: "green", claim_text: "A claim.", detail: "green" },
          { kind: "number_check", verdict: "amber", claim_text: "A number.", detail: "amber" },
        ],
      })
      .returning()
      .get();
    markChecked(db, rfp.rfp_id, item.response_item_id);
  });

  const addItem = (document_type: string, original_filename: string, storage_reference: string) =>
    db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename, normalized_display_name: original_filename, document_type, captured_by: "test", storage_reference, checksum: fs.existsSync(storage_reference) ? sha(storage_reference) : null })
      .returning()
      .get();
  if (extra.pricing) addItem("pricing_form", "Appendix B Pricing Form.docx", "unused");
  if (extra.signed) addItem("submission_form", "Appendix D Submission Form.pdf", "unused");
  for (const a of extra.artifacts ?? []) db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name: a.name, provided: a.provided }).run();

  madeDirs.push(exportDir(rfp.rfp_id));
  return { db, rfp, addItem };
}

describe("exportBuyerDocx", () => {
  it("writes every answer with words, approved or not, says which are approved, and lists only unanswered questions at the end (D-565)", async () => {
    const { db, rfp } = seed([
      { text: "Approved answer about access control." },
      { text: "Still in review.", status: "needs_domain_review" },
      { text: "", status: "not_started" },
    ]);
    const file = await exportBuyerDocx(db, rfp.rfp_id);
    expect(fs.existsSync(file)).toBe(true);

    const xml = execFileSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    expect(xml).toContain("Approved answer about access control.");
    // Approval never decides what is in the file: the answer in review goes in, and says it is not approved yet.
    expect(xml).toContain("Still in review.");
    expect(xml).toContain("Approved. Weakest check: high; checks: 1 green, 1 amber, 0 red.");
    expect(xml).toContain("Not approved yet. Weakest check: high; checks: 1 green, 1 amber, 0 red.");
    expect(xml).toContain("1 of 2 answers are approved.");
    // Only the question with no words is listed at the end.
    expect(xml).toContain("No answer yet");
    expect(xml.slice(xml.indexOf("No answer yet"))).toContain("Requirement 2");
    expect(xml.slice(xml.indexOf("No answer yet"))).not.toContain("Requirement 1");
    expect(xml).toContain("Access control policy (approved trusted)");
    // The long company name appears once, in the footer, not in the body.
    expect(xml).not.toContain("Transworld Systems Inc.");
    expect(execFileSync("unzip", ["-p", file, "word/footer1.xml"], { encoding: "utf8" })).toContain("Transworld Systems Inc.");
    // The event names the answer versions the file carries, and only those.
    const written = db.select().from(response_items).all().filter((r) => r.status !== "not_started").map((r) => r.response_item_id);
    const event = db.select().from(workflow_events).all().find((e) => e.event_type === "export.docx_created")!;
    expect([...(event.metadata.response_item_ids as string[])].sort()).toEqual(written.sort());
    expect(event.metadata).toMatchObject({ answer_count: 2, approved_count: 1, unanswered_count: 1 });
  });

  it("makes a new file when an answer is approved, since the file says which are", async () => {
    const { db, rfp } = seed([{ text: "In review.", status: "needs_domain_review" }]);
    const made = () => db.select().from(workflow_events).all().filter((e) => e.event_type === "export.docx_created").length;
    await exportBuyerDocx(db, rfp.rfp_id, "t", { reuse: true });
    await exportBuyerDocx(db, rfp.rfp_id, "t", { reuse: true });
    expect(made()).toBe(1);
    db.update(response_items).set({ status: "approved" }).run();
    await exportBuyerDocx(db, rfp.rfp_id, "t", { reuse: true });
    expect(made()).toBe(2);
  });

  it("makes a new file when a question's words or number change, so a reused file never prints old words (D-610)", async () => {
    const { db, rfp } = seed([{ text: "Done." }]);
    const xml = (file: string) => execFileSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8" });
    expect(xml(await exportBuyerDocx(db, rfp.rfp_id, "t", { reuse: true }))).toContain("Requirement 0");
    db.update(requirements).set({ requirement_text: "Describe your access control." }).run();
    const edited = xml(await exportBuyerDocx(db, rfp.rfp_id, "t", { reuse: true }));
    expect(edited).toContain("Describe your access control.");
    expect(edited).not.toContain("Requirement 0");
    db.update(requirements).set({ source_label: "7.1" }).run();
    expect(xml(await exportBuyerDocx(db, rfp.rfp_id, "t", { reuse: true }))).toContain("7.1");
  });
});

describe("AI-drafted, unchanged answers in the Word export", () => {
  /** Answer i was drafted by a model and nobody has touched its words. */
  const drafted = (db: Db, ...indexes: number[]) => {
    const rows = db.select().from(response_items).all().sort((a, b) => a.response_text.localeCompare(b.response_text));
    for (const i of indexes) db.update(response_items).set({ ai_run_id: `run-${i}` }).where(eq(response_items.response_item_id, rows[i].response_item_id)).run();
  };
  const xmlOf = (file: string) => execFileSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const count = (xml: string, s: string) => xml.split(s).length - 1;

  it("puts the policy sentence under each untouched answer, approved or not, and the cover counts exactly those", async () => {
    const { db, rfp } = seed([
      { text: "A0 drafted and approved." },
      { text: "A1 drafted and approved." },
      { text: "A2 written by a person." },
      { text: "A3 drafted, still in review.", status: "needs_domain_review" },
    ]);
    drafted(db, 0, 1, 3);
    // A person edited A1 after the draft: version 2 under their name, approved.
    const a1 = db.select().from(response_items).all().find((r) => r.response_text.startsWith("A1"))!;
    db.insert(response_items).values({ ...a1, response_item_id: undefined as unknown as string, version: 2, response_text: "A1 edited by Nikki.", edited_by: "nikki.parker" }).run();

    const line = policy.export.ai_unedited_line.value;
    const xml = xmlOf(await exportBuyerDocx(db, rfp.rfp_id));
    expect(count(xml, line)).toBe(2);
    expect(xml.indexOf(line)).toBeGreaterThan(xml.indexOf("A0 drafted and approved."));
    expect(xml.indexOf(line)).toBeLessThan(xml.indexOf("A1 edited by Nikki."));
    expect(xml.lastIndexOf(line)).toBeGreaterThan(xml.indexOf("A3 drafted, still in review."));
    expect(xml).toContain("2 of 4 answers are AI-drafted and unchanged.");
    const event = db.select().from(workflow_events).all().find((e) => e.event_type === "export.docx_created")!;
    expect(event.metadata.ai_unedited_count).toBe(2);
  });

  it("follows the policy value, and leaves the cover line out when none are untouched", async () => {
    const { db, rfp } = seed([{ text: "B0 drafted." }, { text: "B1 drafted." }]);
    drafted(db, 0, 1);
    const entry = policy.export.ai_unedited_line as { value: string };
    const before = entry.value;
    entry.value = "Words a model wrote; nobody changed them.";
    try {
      const xml = xmlOf(await exportBuyerDocx(db, rfp.rfp_id));
      expect(count(xml, "Words a model wrote; nobody changed them.")).toBe(2);
      expect(xml).not.toContain(before);
      expect(xml).toContain("2 of 2 answers are AI-drafted and unchanged.");
    } finally {
      entry.value = before;
    }

    const none = seed([{ text: "C0 written by a person." }]);
    const xml = xmlOf(await exportBuyerDocx(none.db, none.rfp.rfp_id));
    expect(xml).not.toContain("AI-drafted and unchanged");
    expect(xml).not.toContain(before);
    const event = none.db.select().from(workflow_events).all().find((e) => e.event_type === "export.docx_created")!;
    expect(event.metadata.ai_unedited_count).toBe(0);
  });

  it("says the page's sentence in the working copy, approved or not, and never \"approved\" in it", async () => {
    const { db, rfp } = seed([{ text: "D0 drafted and approved." }, { text: "D1 drafted, in review.", status: "needs_domain_review" }, { text: "D2 a person's." }]);
    drafted(db, 0, 1);
    const { buffer } = await answersWorkingCopy(db, rfp.rfp_id);
    const file = path.join(tmp, "working.docx");
    fs.writeFileSync(file, buffer);
    const xml = xmlOf(file);
    expect(count(xml, "AI-drafted. No one has changed the words yet.")).toBe(2);
    expect(xml).not.toContain(policy.export.ai_unedited_line.value);
  });
});

describe("a row marked Lead-in in the Word files (D-221)", () => {
  const xmlOf = (file: string) => execFileSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const count = (xml: string, s: string) => xml.split(s).length - 1;
  const withLeadIn = () => {
    const seeded = seed([{ text: "E0 approved." }, { text: "E1 approved." }]);
    seeded.db.insert(requirements).values({ rfp_id: seeded.rfp.rfp_id, ordinal: -1, requirement_text: "The Contractor shall:", normalized_requirement: "the contractor shall", category: "operations", kind: "lead_in" }).run();
    return seeded;
  };

  it("goes in word for word, once, above the first answer it introduces", async () => {
    const { db, rfp } = withLeadIn();
    const approved = xmlOf(await exportBuyerDocx(db, rfp.rfp_id));
    expect(count(approved, "The Contractor shall:")).toBe(1);
    expect(approved.indexOf("The Contractor shall:")).toBeLessThan(approved.indexOf("Requirement 0"));
    const file = path.join(tmp, "lead-in.docx");
    fs.writeFileSync(file, (await answersWorkingCopy(db, rfp.rfp_id)).buffer);
    const working = xmlOf(file);
    expect(count(working, "The Contractor shall:")).toBe(1);
    expect(working.indexOf("The Contractor shall:")).toBeLessThan(working.indexOf("Requirement 0"));
  });
});

describe("repeat downloads", () => {
  it("serve the last file and record nothing while the answers are unchanged", async () => {
    const { db, rfp } = seed([{ text: "Approved answer." }]);
    const count = (type: string) => db.select().from(workflow_events).all().filter((e) => e.event_type === type).length;
    const first = await exportBuyerDocx(db, rfp.rfp_id, "nikki.parker", { reuse: true });
    const again = await exportBuyerDocx(db, rfp.rfp_id, "nikki.parker", { reuse: true });
    expect(again).toBe(first);
    expect(count("export.docx_created")).toBe(1);

    const csv = crmCsv(db, rfp.rfp_id, "nikki.parker", { reuse: true });
    expect(crmCsv(db, rfp.rfp_id, "nikki.parker", { reuse: true })).toBe(csv);
    expect(count("export.zoho_csv_created")).toBe(1);

    // A new approved version is a new export.
    const latest = [...latestResponses(db, rfp.rfp_id).values()][0];
    db.insert(response_items).values({ ...latest, response_item_id: undefined as unknown as string, version: latest.version + 1, response_text: "Approved answer, revised." }).run();
    await exportBuyerDocx(db, rfp.rfp_id, "nikki.parker", { reuse: true });
    expect(count("export.docx_created")).toBe(2);
  });
});

describe("fillQuestionnaire", () => {
  it("makes the file when answer cells cannot take them, and says what to do for each answer (D-606)", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Privacy & Security");
    sheet.addRow(["ID", "Mandatory Requirements", "Response", ""]);
    sheet.addRow(["4.01", "Role based access control.", "", ""]);
    sheet.addRow(["4.02", "Multi factor authentication.", "", ""]);
    sheet.addRow(["4.03", "Encryption at rest.", "", ""]);
    sheet.addRow(["4.04", "Describe your history.", "", ""]);
    sheet.mergeCells("C3:D3");
    sheet.getCell("C4").value = { formula: "B4" } as ExcelJS.CellFormulaValue;
    const original = path.join(tmp, "merged-and-formula.xlsx");
    await workbook.xlsx.writeFile(original);
    const checksum = sha(original);
    const { db, rfp, addItem } = seed([
      { text: "Role based access control is used.", slot: { sheet: "Privacy & Security", cell: "C2", checksum } },
      { text: "Multi factor authentication is enforced.", slot: { sheet: "Privacy & Security", cell: "D3", checksum } },
      { text: "Data is encrypted at rest.", slot: { sheet: "Privacy & Security", cell: "C4", checksum } },
      { text: "a".repeat(32_768), slot: { sheet: "Privacy & Security", cell: "C5", checksum } },
      { text: "A second answer slotted to the merged cell.", slot: { sheet: "Privacy & Security", cell: "D3", checksum } },
    ]);
    const item = addItem("questionnaire", "merged-and-formula.xlsx", original);

    const result = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    expect(result.written.map((w) => `${w.cell}=${w.read_back}`)).toEqual(["C2=Role based access control is used."]);
    expect(result.unslotted.map((u) => `${u.source_label}: ${u.reason}`)).toEqual([
      "Q1: The answer's cell (D3) is not in the file: It is inside merged cells that start at C3. Type this answer into the buyer's spreadsheet by hand.",
      "Q2: The answer's cell (C4) is not in the file: It holds a formula. Type this answer into the buyer's spreadsheet by hand.",
      "Q3: The answer's cell (C5) is not in the file: It has 32,768 characters, and an Excel cell holds 32,767. Shorten it, then download again.",
      "Q4: The answer's cell (D3) is not in the file: It is inside merged cells that start at C3. Type this answer into the buyer's spreadsheet by hand.",
    ]);
    const event = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, item.package_item_id)).all().at(-1)!;
    expect(event.metadata!.response_item_ids).toHaveLength(1);
  });

  it("writes the slotted cells, reads them back, and leaves every other cell alone", async () => {
    const original = await questionnaireFile("RFP-26-26 Appendix E - Response Form Final.xlsx");
    const checksum = sha(original);
    const { db, rfp, addItem } = seed([
      { text: "Yes. TSI uses role based access control.", slot: { sheet: "Privacy & Security", cell: "D2", checksum }, response_type: "yes_no" },
      { text: "Multi factor authentication is enforced.", slot: { sheet: "Privacy & Security", cell: "D3", checksum } },
      { text: "An approved answer with nowhere to go.", slot: null },
      { text: "Not approved, written all the same.", slot: { sheet: "Privacy & Security", cell: "D4", checksum }, status: "needs_domain_review" },
    ]);
    const item = addItem("questionnaire", "RFP-26-26 Appendix E - Response Form Final.xlsx", original);

    const result = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    expect(path.basename(result.path)).toMatch(/^\d{8}-\d{4}-RFP-26-26 Appendix E - Response Form Final\.xlsx$/);
    expect(result.written.map((w) => `${w.sheet}!${w.cell}`)).toEqual(["Privacy & Security!D2", "Privacy & Security!C2", "Privacy & Security!D3", "Privacy & Security!D4"]);
    expect(result.written.map((w) => w.read_back)).toEqual(["Yes. TSI uses role based access control.", "Yes", "Multi factor authentication is enforced.", "Not approved, written all the same."]);
    expect(result.unslotted.map((u) => u.source_label)).toEqual(["Q2"]);

    const before = new ExcelJS.Workbook();
    await before.xlsx.readFile(original);
    const after = new ExcelJS.Workbook();
    await after.xlsx.readFile(result.path);
    const touched = new Set(result.written.map((w) => `${w.sheet}!${w.cell}`));
    for (const sheet of before.worksheets) {
      const mirror = after.getWorksheet(sheet.name)!;
      sheet.eachRow({ includeEmpty: true }, (row, r) => {
        row.eachCell({ includeEmpty: true }, (cell, c) => {
          const address = `${sheet.name}!${cell.address}`;
          if (touched.has(address)) return;
          expect(`${address}=${mirror.getRow(r).getCell(c).value ?? ""}`).toBe(`${address}=${cell.value ?? ""}`);
        });
      });
    }
    // The client's style on the answer cell survives the write, and the text wraps.
    const filled = after.getWorksheet("Privacy & Security")!.getCell("D2");
    expect(filled.font).toEqual({ name: "Arial", size: 11, italic: true });
    expect(filled.fill).toEqual({ type: "pattern", pattern: "solid", fgColor: { argb: "FFECF4FE" } });
    expect(filled.alignment?.wrapText).toBe(true);
    expect(typeof filled.value).toBe("string");
  });
});

describe("a questionnaire whose file is gone (D-431)", () => {
  it("reads as not stored, so Export and Ask never offer its download", async () => {
    const original = await questionnaireFile("Kept.xlsx");
    const { db, rfp, addItem } = seed([{ text: "Yes.", slot: { sheet: "Privacy & Security", cell: "D2" } }]);
    const kept = addItem("questionnaire", "Kept.xlsx", original);
    const gone = addItem("questionnaire", "Gone.xlsx", path.join(tmp, "not-here.xlsx"));
    const stored = new Map(exportPage(db, rfp.rfp_id)!.questionnaires.map((q) => [q.package_item_id, q.stored]));
    expect(stored).toEqual(new Map([[kept.package_item_id, true], [gone.package_item_id, false]]));
    const view = exportView.read({ db, params: { rfp_id: rfp.rfp_id } } as never) as { questionnaires: { id: string; stored: boolean; fix?: string }[] };
    expect(view.questionnaires.find((q) => q.id === gone.package_item_id)).toMatchObject({ stored: false, fix: "Signet no longer has this workbook, so it cannot fill it. Ask a super admin." });
    expect(view.questionnaires.find((q) => q.id === kept.package_item_id)).toMatchObject({ stored: true });
    expect(view.questionnaires.find((q) => q.id === kept.package_item_id)).not.toHaveProperty("fix");
  });
});

describe("a workbook added again under the same name (D-431, Code review)", () => {
  it("fills nothing into the new copy without Read the RFP again, because the rows still point at the old one", async () => {
    const original = await questionnaireFile("Appendix E.xlsx");
    const { db, rfp, addItem } = seed([{ text: "Yes. RBAC.", slot: { sheet: "Privacy & Security", cell: "D2", checksum: sha(original) } }]);
    const old = addItem("questionnaire", "Appendix E.xlsx", original);
    db.insert(document_passages).values({ passage_id: "pe1", package_item_id: old.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, shape: "paragraph", text: "Role based access control.", label: null, body_start: 0, page: null, locator: "Privacy & Security!B2", anchor: [], style: {}, char_count: 26 }).run();
    db.update(requirements).set({ passage_ids: ["pe1"] }).where(eq(requirements.rfp_id, rfp.rfp_id)).run();
    expect((await fillQuestionnaire(db, rfp.rfp_id, old.package_item_id)).written.length).toBeGreaterThan(0);
    // The same file added again: a new item that supersedes the old one.
    const again = addItem("questionnaire", "Appendix E.xlsx", original);
    db.update(package_items).set({ supersedes_package_item_id: old.package_item_id }).where(eq(package_items.package_item_id, again.package_item_id)).run();
    db.update(package_items).set({ version_status: "superseded" }).where(eq(package_items.package_item_id, old.package_item_id)).run();
    expect((await fillQuestionnaire(db, rfp.rfp_id, again.package_item_id)).written).toEqual([]);
    // D-451: and the old copy now refuses, so neither copy fills without Read the RFP again.
    await expect(fillQuestionnaire(db, rfp.rfp_id, old.package_item_id)).rejects.toThrow(READ_AGAIN);
  });
});

describe("fillQuestionnaire and the file it was read from (D-451)", () => {
  it("leaves out a row whose slot names another file's checksum, fills the rest, and refuses a file whose stored bytes changed", async () => {
    const original = await questionnaireFile("checksum.xlsx");
    const { db, rfp, addItem } = seed([
      { text: "Role based access control is used.", slot: { sheet: "Privacy & Security", cell: "D2", checksum: "0".repeat(64) } },
      { text: "Multi factor authentication is enforced.", slot: { sheet: "Privacy & Security", cell: "D3", checksum: sha(original) } },
    ]);
    const item = addItem("questionnaire", "checksum.xlsx", original);
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    expect(fill.written.map((w) => w.cell)).toEqual(["D3"]);
    expect(fill.unslotted.map((u) => `${u.source_label}: ${u.reason}`)).toEqual([`Q0: ${READ_AGAIN_ROW}`]);
    // The package row's checksum is the stored bytes' too: a file changed on disk refuses.
    fs.appendFileSync(original, "changed on disk");
    const slotted = seed([{ text: "Role based access control is used.", slot: { sheet: "Privacy & Security", cell: "D2", checksum: item.checksum! } }]);
    const again = slotted.addItem("questionnaire", "checksum.xlsx", original);
    slotted.db.update(package_items).set({ checksum: item.checksum }).where(eq(package_items.package_item_id, again.package_item_id)).run();
    await expect(fillQuestionnaire(slotted.db, slotted.rfp.rfp_id, again.package_item_id)).rejects.toThrow(READ_AGAIN);
  });

  it("refuses a workbook that a newer copy replaced", async () => {
    const original = await questionnaireFile("replaced.xlsx");
    const { db, rfp, addItem } = seed([{ text: "Role based access control is used.", slot: { sheet: "Privacy & Security", cell: "D2", checksum: sha(original) } }]);
    const item = addItem("questionnaire", "replaced.xlsx", original);
    db.update(package_items).set({ version_status: "superseded" }).where(eq(package_items.package_item_id, item.package_item_id)).run();
    await expect(fillQuestionnaire(db, rfp.rfp_id, item.package_item_id)).rejects.toThrow(READ_AGAIN);
  });

  it("fills slots kept before checksums when the headings and each row's words still match", async () => {
    const original = await questionnaireFile("older.xlsx");
    const { db, rfp, addItem } = seed([
      { text: "TSI uses role based access control.", question: "4.01 Role based access control.", slot: { sheet: "Privacy & Security", cell: "D2" } },
      { text: "Multi factor authentication is enforced.", question: "Multi factor authentication.", slot: { sheet: "Privacy & Security", cell: "D3" } },
    ]);
    const fill = await fillQuestionnaire(db, rfp.rfp_id, addItem("questionnaire", "older.xlsx", original).package_item_id);
    expect(fill.written.map((w) => `${w.cell}=${w.read_back}`)).toEqual(["D2=TSI uses role based access control.", "D3=Multi factor authentication is enforced."]);
  });

  it("leaves out a slot kept before checksums when a row's words moved, and fills the rest", async () => {
    const original = await questionnaireFile("moved.xlsx");
    const { db, rfp, addItem } = seed([
      { text: "TSI uses role based access control.", question: "Role based access control.", slot: { sheet: "Privacy & Security", cell: "D2" } },
      // The sheet's D3 row asks about multi factor authentication, not encryption.
      { text: "Data is encrypted at rest.", question: "Encryption at rest.", slot: { sheet: "Privacy & Security", cell: "D3" } },
    ]);
    const fill = await fillQuestionnaire(db, rfp.rfp_id, addItem("questionnaire", "moved.xlsx", original).package_item_id);
    expect(fill.written.map((w) => w.cell)).toEqual(["D2"]);
    expect(fill.unslotted.map((u) => `${u.source_label}: ${u.reason}`)).toEqual([`Q1: ${READ_AGAIN_ROW}`]);
  });

  it("leaves out a slot kept before checksums when the answer column is no longer where the read found it, or its row's words are too short to prove anything", async () => {
    const original = await questionnaireFile("column.xlsx");
    const { db, rfp, addItem } = seed([
      { text: "TSI uses role based access control.", question: "Role based access control.", slot: { sheet: "Privacy & Security", cell: "B2" } },
      // C2 is not the answer column either; and D1's row is the header.
      { text: "Header row.", question: "Mandatory Requirements", slot: { sheet: "Privacy & Security", cell: "D1" } },
    ]);
    const fill = await fillQuestionnaire(db, rfp.rfp_id, addItem("questionnaire", "column.xlsx", original).package_item_id);
    expect(fill.written).toEqual([]);
    expect(fill.unslotted.map((u) => u.reason)).toEqual([READ_AGAIN_ROW, READ_AGAIN_ROW]);
  });

  it("checks the file before serving an earlier fill again", async () => {
    const original = await questionnaireFile("reuse.xlsx");
    const { db, rfp, addItem } = seed([{ text: "Role based access control is used.", slot: { sheet: "Privacy & Security", cell: "D2", checksum: sha(original) } }]);
    const item = addItem("questionnaire", "reuse.xlsx", original);
    const first = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "test", { reuse: true });
    expect((await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "test", { reuse: true })).path).toBe(first.path);
    db.update(package_items).set({ version_status: "superseded" }).where(eq(package_items.package_item_id, item.package_item_id)).run();
    await expect(fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "test", { reuse: true })).rejects.toThrow(READ_AGAIN);
  });
});

describe("crmPreview", () => {
  it("maps what the template maps, marks the rest unmapped, and touches no network", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { db, rfp } = seed([{ text: "An answer." }]);
    const preview = crmPreview(db, rfp.rfp_id);

    expect(preview.note).toBe("Preview only. Nothing is written to the CRM.");
    expect(preview.rows.map((r) => r.field)).toEqual(["Name", "Issuer", "Entity", "Line of business", "RFP type", "Deadline", "State", "Decision", "Tier", "Owner", "Value"]);
    expect(preview.rows.find((r) => r.field === "RFP type")).toMatchObject({ app_value: "not set", crm_field: "RFP_Type" });
    expect(preview.rows.every((r) => r.crm_value.includes("unknown"))).toBe(true);
    expect(preview.rows.find((r) => r.field === "Tier")).toMatchObject({ crm_module: "RFPs", conflict_policy: "no_silent_overwrite", confirmed: false });
    expect(preview.rows.find((r) => r.field === "Issuer")).toMatchObject({ crm_module: "RFPs", crm_field: "Client_Prospect_Name" });
    expect(preview.rows.find((r) => r.field === "Entity")).toMatchObject({ crm_field: "Subsidiary" });
    expect(preview.rows.find((r) => r.field === "Value")).toMatchObject({ crm_module: "unmapped", crm_field: "unmapped" });

    const csv = crmCsv(db, rfp.rfp_id);
    expect(fs.readFileSync(csv, "utf8").split("\n")[0]).toBe("# Preview only. Nothing is written to the CRM.");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  // D-583: the preview says what the create sends: Other for a CSP, as Zoho's picklist has no CSP.
  it("says Other for a CSP, as the CRM create sends", () => {
    const { db, rfp } = seed([{ text: "An answer." }]);
    db.update(rfp_opportunities).set({ rfx_type: "csp" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(crmPreview(db, rfp.rfp_id).rows.find((r) => r.field === "RFP type")).toMatchObject({ app_value: "Other" });
  });
});

describe("submission", () => {
  // The old way pinned: final QA by the press, and Send listing every check (D-528, D-529 off).
  beforeEach(() => {
    vi.stubEnv("FINAL_QA_START", "press");
    vi.stubEnv("SEND_CHECKS", "all");
  });
  afterEach(() => vi.unstubAllEnvs());
  // ChecklistItem carries five flags; only some mixes mean anything. The count, the rail and the row marks read them, so a
  // mix none of them can draw (an advisory row that blocks, a row "not checked" that is met) fails here first.
  it("never mixes the checklist flags in a way the page cannot draw", () => {
    const states = [
      seed([]),
      seed([{ text: "Approved." }, { text: "Open.", status: "needs_domain_review" }], { pricing: true, artifacts: [{ name: "Certificate of insurance", provided: false }] }),
      seed([{ text: "Approved." }], { checks: false }),
    ];
    const last = states[states.length - 1];
    recordEvent(last.db, { correlation_id: "test", rfp_id: last.rfp.rfp_id, event_type: "proposal.downloaded", actor_type: "user", actor_id: "nikki.parker", related_object_type: "proposal", metadata: { file_name: "p.docx", unfilled: ["[Response Title]"], cover: "editorial" } });
    // A reminder a person marked done is met, still advisory and never blocking.
    markReminder(last.db, { rfp_id: last.rfp.rfp_id, reminder: "letter_signed", done: true, actor_id: "joana.neal" });
    const seen = new Set<string>();
    for (const { db, rfp } of states)
      for (const i of submissionChecklist(db, rfp.rfp_id)) {
        const flags = [i.ok && "ok", i.blocking && "blocking", i.unchecked && "unchecked", i.vacuous && "vacuous", i.advisory && "advisory"].filter(Boolean).join("+");
        seen.add(flags);
        expect.soft(i.advisory && i.blocking, `${i.key}: advisory and blocking`).toBeFalsy();
        expect.soft(i.unchecked && i.ok, `${i.key}: not checked yet, and met`).toBeFalsy();
        expect.soft(i.vacuous && !i.ok, `${i.key}: nothing to check, and not met`).toBeFalsy();
        expect.soft(i.vacuous && i.unchecked, `${i.key}: nothing to check, and not checked`).toBeFalsy();
      }
    // The states above reach each kind of row: blocking, advisory (open and marked done), not checked yet, nothing to check yet.
    expect([...seen].some((f) => f.includes("blocking"))).toBe(true);
    expect([...seen].some((f) => f.includes("advisory"))).toBe(true);
    expect([...seen].some((f) => f.includes("unchecked"))).toBe(true);
    expect([...seen].some((f) => f.includes("vacuous"))).toBe(true);
    expect(seen.has("ok+advisory")).toBe(true);
  });

  it("names an approved answer the checks never read, and blocks on it", () => {
    const { db, rfp } = seed([{ text: "Approved." }, { text: "Also approved." }]);
    const latest = [...latestResponses(db, rfp.rfp_id).values()][1];
    // A new approved version the checks haven't read (approved before checks were required).
    db.insert(response_items).values({ ...latest, response_item_id: undefined as unknown as string, version: latest.version + 1, response_text: "Approved, revised." }).run();
    const item = submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "answers_checked")!;
    expect(item).toMatchObject({ ok: false, blocking: true });
    expect(item.detail).toContain("Q1");
  });

  it("reports each checklist item with the blocking detail", () => {
    const { db, rfp } = seed([{ text: "Approved." }, { text: "Open.", status: "needs_domain_review" }], {
      pricing: true,
      artifacts: [{ name: "Certificate of insurance", provided: false }],
    });
    const checklist = submissionChecklist(db, rfp.rfp_id);
    expect(Object.fromEntries(checklist.map((i) => [i.key, i.ok]))).toEqual({
      deadline_confirmed: false,
      questions_approved: false,
      answers_checked: true,
      no_blanks: true,
      certification_claims: true,
      no_guess_blanks: true,
      final_qa: false,
      submit_checks: true,
      required_artifacts: false,
      compliance_matrix: true,
      open_gates: true,
      pricing_form: true,
      signed_forms: false,
      package_files: false,
      authorization: false,
      receipt: false,
    });
    expect(checklist.find((i) => i.key === "questions_approved")!.detail).toBe("1 question is not done yet. 1 written answer is not approved yet.");
    expect(checklist.find((i) => i.key === "required_artifacts")!.detail).toContain("Certificate of insurance");
  });

  it("names the brackets the last branded proposal still showed, once one is downloaded, without blocking (D-263)", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const items = () => submissionChecklist(db, rfp.rfp_id);
    expect(items().find((i) => i.key === "branded_proposal")).toBeUndefined();
    const download = (unfilled: string[]) =>
      recordEvent(db, { correlation_id: "test", rfp_id: rfp.rfp_id, event_type: "proposal.downloaded", actor_type: "user", actor_id: "nikki.parker", related_object_type: "proposal", metadata: { file_name: "p.docx", unfilled } });
    download(["[Response Title]", "[One closing line for this RFP]", "[Appendix content: add the exhibit]"]);
    const left = items().find((i) => i.key === "branded_proposal")!;
    expect(left).toMatchObject({ ok: false, blocking: false });
    expect(left.detail).toContain("2 [brackets]: Cover title, Closing line");
    expect(left.detail).not.toContain("Appendix");
    download(["[Appendix content: add the exhibit]"]);
    expect(items().find((i) => i.key === "branded_proposal")).toMatchObject({ ok: true, blocking: false });
  });

  it("adds the logo and signature reminders once a branded proposal is downloaded, outside the count and never blocking (D-417)", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const keys = () => submissionChecklist(db, rfp.rfp_id).filter((i) => i.key === "client_logo" || i.key === "letter_signed");
    expect(keys()).toEqual([]);
    const download = (cover: string) =>
      recordEvent(db, { correlation_id: "test", rfp_id: rfp.rfp_id, event_type: "proposal.downloaded", actor_type: "user", actor_id: "nikki.parker", related_object_type: "proposal", metadata: { file_name: "p.docx", unfilled: [], cover } });
    download("editorial");
    expect(keys()).toMatchObject([
      { key: "client_logo", ok: false, blocking: false, advisory: true, label: "Add the client's logo where the cover shows it" },
      { key: "letter_signed", ok: false, blocking: false, advisory: true, label: "Sign the letter" },
    ]);
    // A person marks it; the latest mark wins, and taking it back opens the row again.
    expect(markReminder(db, { rfp_id: rfp.rfp_id, reminder: "letter_signed", done: true, actor_id: "joana.neal" })).toEqual({ ok: true, message: "Marked done." });
    expect(keys().find((i) => i.key === "letter_signed")).toMatchObject({ ok: true, confirmed: { by: "joana.neal", note: null } });
    expect(markReminder(db, { rfp_id: rfp.rfp_id, reminder: "letter_signed", done: true, actor_id: "joana.neal" }).message).toBe("Already marked done.");
    expect(markReminder(db, { rfp_id: rfp.rfp_id, reminder: "letter_signed", done: false, actor_id: "joana.neal" })).toEqual({ ok: true, message: "Marked not done." });
    expect(keys().find((i) => i.key === "letter_signed")).toMatchObject({ ok: false });
    expect(markReminder(db, { rfp_id: rfp.rfp_id, reminder: "signature", done: true, actor_id: "joana.neal" }).ok).toBe(false);
    // The dark cover has no place for the client's logo.
    download("full_bleed");
    expect(keys().map((i) => i.key)).toEqual(["letter_signed"]);
    // Never counted: the count is the same with every reminder open.
    const counted = submissionChecklist(db, rfp.rfp_id).filter((i) => !i.vacuous && !i.advisory).map((i) => i.key);
    expect(counted).not.toContain("letter_signed");
    // Submitted: only a row marked done stays, as the record, and marking is refused.
    download("editorial");
    markReminder(db, { rfp_id: rfp.rfp_id, reminder: "client_logo", done: true, actor_id: "joana.neal" });
    db.update(rfp_opportunities).set({ lifecycle_state: "awaiting_outcome" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(keys().map((i) => [i.key, i.ok])).toEqual([["client_logo", true]]);
    expect(markReminder(db, { rfp_id: rfp.rfp_id, reminder: "letter_signed", done: true, actor_id: "joana.neal" }).ok).toBe(false);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "submission.reminder_marked")).all();
    expect(events.every((e) => e.actor_type === "user")).toBe(true);
  });

  it("lists a gate left undecided after a pursue as a blocking condition", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const req = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).get()!;
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, gate_category: "implementation", system_classification: "unresolved", system_rationale: "r", confidence: 0.5 }).run();
    const item = submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "open_gates")!;
    expect(item).toMatchObject({ ok: false, blocking: true });
    expect(item.detail).toContain("still undecided");
  });

  it("shows the Submit checks as unmet, and an authorization over them records them (D-151, D-545)", () => {
    const { db, rfp } = seed([{ text: "Approved." }], { pricing: true, signed: true, checks: false });
    signOffFinalQaAfterReview(db, rfp.rfp_id);
    const item = submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "submit_checks")!;
    expect(item).toMatchObject({ ok: false, blocking: true });
    expect(item.detail).toBe("Still to confirm: submission instructions reviewed, package complete.");
    const anyway = authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal", package_version: "v1", conditions: [] });
    expect(anyway.ok).toBe(true);
    const event = db.select().from(workflow_events).all().filter((e) => e.event_type === "submission.authorized").at(-1)!;
    expect((event.metadata as { unmet_items: string[] }).unmet_items).toContain("submit_checks");

    confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "submit", keys: ["submission_instructions_checked"], notes: { submission_instructions_checked: "One PDF, portal upload, by 2 pm." }, actor_id: "nikki.parker" });
    confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "submit", keys: ["package_complete"], actor_id: "nikki.parker" });
    expect(submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "submit_checks")!.ok).toBe(true);
    expect(authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal", package_version: "v1", conditions: ["Artifacts noted."] }).ok).toBe(true);
  });

  it("names answers that still carry a blank or an unfilled client name", () => {
    const { db, rfp } = seed([{ text: "We serve [ClientName] with XXX agents." }, { text: "Clean." }]);
    const item = submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "no_blanks")!;
    expect(item).toMatchObject({ ok: false, blocking: false });
    expect(item.detail).toMatch(/^Fill before it goes out: /);
  });

  it("reads Not checked when nothing was extracted, until a person confirms none are required", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const before = submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "required_artifacts")!;
    expect(before).toMatchObject({ ok: false, unchecked: true, blocking: true });
    expect(before.detail).toContain("Check the solicitation");

    expect(confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: " " }).ok).toBe(false);
    expect(confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: "Section 5 lists no forms." }).ok).toBe(true);
    const after = submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "required_artifacts")!;
    expect(after).toMatchObject({ ok: true, unchecked: false, confirmed: { by: "nikki.parker", note: "Section 5 lists no forms." } });
  });

  it("refuses the confirmation once artifacts are extracted", () => {
    const { db, rfp } = seed([{ text: "Approved." }], { artifacts: [{ name: "Certificate of insurance", provided: false }] });
    expect(confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: "Checked." }).ok).toBe(false);
  });

  it("authorizes over unmet items with no condition, and records them (D-545)", async () => {
    const { db, rfp } = seed([{ text: "Approved." }, { text: "Open.", status: "needs_domain_review" }], { pricing: true, signed: true });
    const input = { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal" as const, package_version: "v1", conditions: [] as string[] };

    await exportBuyerDocx(db, rfp.rfp_id);
    const accepted = authorizeSubmission(db, input);
    expect(accepted.ok).toBe(true);
    expect(accepted.ok === true && accepted.value.package_checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("submission_ready");
  });

  it("records a receipt after an authorization", () => {
    const { db, rfp } = seed([{ text: "Approved." }], { pricing: true, signed: true });

    signOff(db, rfp.rfp_id);
    confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: "The solicitation asks for the response only." });
    authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal", package_version: "v1", conditions: [] });
    const receipt = recordReceipt(db, {
      rfp_id: rfp.rfp_id,
      submitted_by: "nikki.parker",
      submission_method: "portal",
      confirmation_type: "portal_screen",
      confirmation_identifier: "SGI-26-26-001",
      evidence_references: ["screenshot.png"],
    });
    expect(receipt.ok).toBe(true);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("awaiting_outcome");
  });

  it("flags an outcome where the deal and the disposition disagree", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const aligned = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Closed Won", rfp_disposition: "won", confirmed_by: "nikki.parker" });
    expect(aligned.ok === true && aligned.value.reconciliation_status).toBe("aligned");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("won_closed");

    const mismatch = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Closed Lost", rfp_disposition: "Awarded to TSI", confirmed_by: "nikki.parker" });
    expect(mismatch.ok === true && mismatch.value.reconciliation_status).toBe("mismatch");
    expect(mismatch.ok === true && mismatch.value.final_outcome).toBe("unknown");
    // A mismatch never closes the RFP on its own: a person resolves it.
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("won_closed");
  });

  it("reads \"Not awarded\" as lost, not won", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const r = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Closed Lost", rfp_disposition: "Not awarded", confirmed_by: "nikki.parker" });
    expect(r.ok === true && r.value).toMatchObject({ reconciliation_status: "aligned", final_outcome: "lost" });
  });

  it("reads the CRM's Pass as TSI withdrawing, so the RFP closes", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const pass = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Pass", final_outcome: "withdrawn", confirmed_by: "nikki.parker" });
    expect(pass.ok === true && pass.value).toMatchObject({ reconciliation_status: "aligned", final_outcome: "withdrawn" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("withdrawn_closed");
  });

  it("reconciles the final outcome against the CRM's disposition (D-041)", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const state = () => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state;
    const waiting = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: null, final_outcome: "won", confirmed_by: "nikki.parker" });
    expect(waiting.ok === true && waiting.value.reconciliation_status).toBe("pending_confirmation");
    expect(state()).not.toBe("won_closed");

    const awaiting = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Awaiting Response from Client/Prospect", final_outcome: "won", confirmed_by: "nikki.parker" });
    expect(awaiting.ok === true && awaiting.value.reconciliation_status).toBe("mismatch");

    const aligned = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Won", final_outcome: "won", confirmed_by: "nikki.parker" });
    expect(aligned.ok === true && aligned.value).toMatchObject({ reconciliation_status: "aligned", rfp_disposition: null });
    expect(state()).toBe("won_closed");
  });

  it("resolves a mismatch only with a person's outcome and reason, keeping both sources", () => {
    const { db, rfp } = seed([{ text: "Approved." }]);
    const none = resolveOutcomeMismatch(db, { rfp_id: rfp.rfp_id, final_outcome: "lost", reason: "x", resolved_by: "nikki.parker" });
    expect(none.ok).toBe(false);

    const m = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Closed Lost", rfp_disposition: "Awarded to TSI", confirmed_by: "nikki.parker" });
    if (!m.ok) throw new Error(m.error);
    expect(mismatchResolution(db, m.value.outcome_record_id)).toBeUndefined();
    expect(resolveOutcomeMismatch(db, { rfp_id: rfp.rfp_id, final_outcome: "unknown", reason: "why", resolved_by: "nikki.parker" }).ok).toBe(false);

    const r = resolveOutcomeMismatch(db, { rfp_id: rfp.rfp_id, final_outcome: "lost", reason: "The award letter went to another vendor; the disposition was entered early.", resolved_by: "nikki.parker" });
    if (!r.ok) throw new Error(r.error);
    expect(r.value).toMatchObject({ reconciliation_status: "mismatch", final_outcome: "lost", deal_status: "Closed Lost", rfp_disposition: "Awarded to TSI" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("lost_closed");
    expect(mismatchResolution(db, m.value.outcome_record_id)?.reason).toMatch(/award letter/);
  });

  it("keeps the authorization's rationale on its event", () => {
    const { db, rfp } = seed([{ text: "Approved." }], { pricing: true, signed: true });
    const a = authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal", package_version: "v1", conditions: ["c"], rationale: "Owner approved the final package on the call." });
    expect(a.ok).toBe(true);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "submission.authorized")).all().at(-1)!;
    expect(ev.reason).toBe("Owner approved the final package on the call.");
    expect((ev.metadata as Record<string, unknown>).rationale).toBe("Owner approved the final package on the call.");
  });
});

/** A new version of requirement Q<i>, as a re-draft or an edit after approval writes it. */
function addVersion(db: Db, rfp_id: string, source_label: string, version: number, response_text: string, status: "approved" | "needs_domain_review") {
  const requirement = db.select().from(requirements).where(eq(requirements.source_label, source_label)).all().find((r) => r.rfp_id === rfp_id)!;
  db.insert(response_items).values({ rfp_id, requirement_id: requirement.requirement_id, version, response_text, status, confidence_profile: PROFILE }).run();
}

describe("latest version per requirement (A10, E2)", () => {
  it("ships only the latest version, approved or not, never an older approved one (D-565)", async () => {
    const original = await questionnaireFile("latest-version.xlsx");
    const checksum = sha(original);
    const { db, rfp, addItem } = seed([
      { text: "Approved v1, then edited.", slot: { sheet: "Privacy & Security", cell: "D2", checksum } },
      { text: "Approved v1, then approved again.", slot: { sheet: "Privacy & Security", cell: "D3", checksum } },
    ]);
    addVersion(db, rfp.rfp_id, "Q0", 2, "Edited v2, not yet approved.", "needs_domain_review");
    addVersion(db, rfp.rfp_id, "Q1", 2, "Approved v2.", "approved");

    expect([...latestResponses(db, rfp.rfp_id).values()].map((r) => r.version)).toEqual([2, 2]);
    expect([...latestResponses(db, rfp.rfp_id, { approvedOnly: true }).values()].map((r) => r.response_text)).toEqual(["Approved v2."]);

    const xml = execFileSync("unzip", ["-p", await exportBuyerDocx(db, rfp.rfp_id), "word/document.xml"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    expect(xml).not.toContain("Approved v1, then edited.");
    expect(xml).toContain("Edited v2, not yet approved.");
    expect(xml).not.toContain("Approved v1, then approved again.");
    expect(xml.split("Approved v2.").length - 1).toBe(1);
    expect(xml).toContain("Every question has an answer.");

    const fill = await fillQuestionnaire(db, rfp.rfp_id, addItem("questionnaire", "latest-version.xlsx", original).package_item_id);
    expect(fill.written.map((w) => `${w.cell}=${w.read_back}`)).toEqual(["D2=Edited v2, not yet approved.", "D3=Approved v2."]);

    expect(submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "questions_approved")!.detail).toBe("1 question is not done yet. 1 written answer is not approved yet.");
  });
});

describe("authorizeSubmission scope", () => {
  it("refuses only an RFP already sent or closed (D-545)", () => {
    const { db, rfp } = seed([{ text: "Approved." }], { pricing: true, signed: true });
    db.update(rfp_opportunities).set({ lifecycle_state: "awaiting_outcome" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const refused = authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal", package_version: "v1", conditions: [] });
    expect(refused.ok).toBe(false);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("awaiting_outcome");
  });

  it("hashes only the branded proposal the .zip made and the latest fill, never the plain Word document or every file in the folder (D-419)", async () => {
    const original = await questionnaireFile("scope.xlsx");
    const { db, rfp, addItem } = seed([{ text: "Approved.", slot: { sheet: "Privacy & Security", cell: "D2", checksum: sha(original) } }], { pricing: true, signed: true });
    const dir = exportDir(rfp.rfp_id);
    fs.writeFileSync(path.join(dir, "20000101-0000-responses.docx"), "an older export");
    crmCsv(db, rfp.rfp_id);
    await exportBuyerDocx(db, rfp.rfp_id);
    const proposal = (await packageProposal(db, rfp.rfp_id, "nikki.parker"))!;
    // The same proposal again is the same file, so an authorization does not read it as changed.
    expect((await packageProposal(db, rfp.rfp_id, "nikki.parker"))!.file).toBe(proposal.file);
    const fill = await fillQuestionnaire(db, rfp.rfp_id, addItem("questionnaire", "scope.xlsx", original).package_item_id);

    signOff(db, rfp.rfp_id);
    confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: "The solicitation asks for the response only." });
    expect(authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: "nikki.parker", submission_method: "portal", package_version: "v1", conditions: [] }).ok).toBe(true);
    const files = lastEvent(db, rfp.rfp_id, "submission.authorized")!.metadata.export_files;
    expect(files).toEqual([path.relative(process.cwd(), proposal.file), path.relative(process.cwd(), fill.path)].sort());
  });
});

describe("csvCell", () => {
  it("defuses formulas and quotes separators", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-1+2, then")).toBe(`"'-1+2, then"`);
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe("");
    expect(csvCell("plain")).toBe("plain");
  });
});
