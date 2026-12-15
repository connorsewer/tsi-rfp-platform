import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, document_imports, package_items, people, proposed_changes, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { exportDir } from "./paths";
import { fillQuestionnaire } from "./xlsx-fill";
import { copyIdOf, writeCells } from "./xlsx-cells";
import { BLANK_ORIGINAL, broughtBeforeOf, FINAL_FILE, importExcelCopy, NOT_A_COPY, NOT_XLSX, OLD_OR_LOCKED, readMarks, TOO_DIFFERENT } from "./excel-back";
import { setSheetMark } from "./sheet-marks";
import { COMPLIANCE_LIST, complianceListWorkbook } from "@/lib/ingest/__fixtures__/compliance-list";
import { matchSheet } from "./excel-match";
import { excelCopyOutcome } from "./upload-lines";
import { marksBackView } from "./marks-back";
import { FORMATTING_LOST, placeEdit } from "./place-edit";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsi-excel-back-"));
const madeDirs: string[] = [];
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const dir of madeDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const SHEET = "Privacy & Security";
const QUESTIONS = ["Role based access control.", "Multi factor authentication.", "Encryption at rest.", "Annual penetration testing."];

async function questionnaireFile(name: string): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(SHEET);
  sheet.addRow(["ID", "Mandatory Requirements", "Proponent Response (Yes/No)", "Proponent Substantiation"]);
  QUESTIONS.forEach((q, i) => sheet.addRow([`4.0${i + 1}`, q, "", ""]));
  workbook.addWorksheet("Cover").addRow(["Do not touch this."]);
  const file = path.join(tmp, name);
  await workbook.xlsx.writeFile(file);
  return file;
}

const sha = (file: string | Buffer) => crypto.createHash("sha256").update(typeof file === "string" ? fs.readFileSync(file) : file).digest("hex");

interface Answer {
  text: string;
  status?: "approved" | "drafted";
}

/** Four questions in rows 2..5, answers in column D; an answer per entry, written into its row. */
async function seed(answers: Array<Answer | null>) {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Excel back RFP", issuer_name: "Province of Testing", lifecycle_state: "drafting", support_tier: "white_glove", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
  const original = await questionnaireFile(`${rfp.rfp_id}-Appendix E.xlsx`);
  const checksum = sha(original);
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Appendix E.xlsx", normalized_display_name: "Appendix E.xlsx", document_type: "questionnaire", captured_by: "test", storage_reference: original, checksum })
    .returning()
    .get();
  const source = db.insert(content_items).values({ title: "Policy", content_type: "policy_or_control", content_text_or_reference: "x", content_hash: "h", trust_status: "approved_trusted", origin: "library_doc" }).returning().get();
  const ids: string[] = [];
  QUESTIONS.forEach((q, i) => {
    const req = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: q, normalized_requirement: q.toLowerCase(), category: "security", source_label: `Q${i}`, response_type: "narrative", answer_slot: { sheet: SHEET, cell: `D${i + 2}`, checksum } })
      .returning()
      .get();
    ids.push(req.requirement_id);
    const a = answers[i];
    if (!a) return;
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: a.text, status: a.status ?? "approved", source_content_item_ids: [source.content_item_id] }).run();
  });
  madeDirs.push(exportDir(rfp.rfp_id), path.join(process.cwd(), "data", "uploads", rfp.rfp_id));
  return { db, rfp_id: rfp.rfp_id, item, ids, original };
}

/** Edit the copy the way Excel does when it keeps the file's own parts: only the named cells change. */
const editKeeping = async (file: string, writes: Array<{ cell: string; text: string }>) => (await writeCells(fs.readFileSync(file), writes.map((w) => ({ sheet: SHEET, cell: w.cell, text: w.text })))).file;

/** Edit the copy the way another program saves it: every part written again, so the copy's id is gone. */
async function editRewriting(file: string, edit: (sheet: ExcelJS.Worksheet) => void): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  edit(book.getWorksheet(SHEET)!);
  return Buffer.from(await book.xlsx.writeBuffer());
}

const bringBack = (db: Db, rfp_id: string, buffer: Buffer, file_name = "WORKING COPY - Appendix E.xlsx") => importExcelCopy(db, { rfp_id, file_name, buffer, actor_id: "joana" });
const changesOf = (db: Db) => db.select().from(proposed_changes).all();

describe("the Excel working copy", () => {
  it("writes every latest answer, approved or not, with no marks, under its own event, name and id", async () => {
    const { db, rfp_id, item } = await seed([{ text: "Approved words." }, { text: "Drafted words.", status: "drafted" }, null, null]);
    const r = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    expect(path.basename(r.path)).toMatch(/WORKING COPY - not for the buyer - Appendix E\.xlsx$/);
    expect(r.copy_id).toMatch(/^[0-9a-f-]{36}$/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(r.path);
    expect(book.getWorksheet(SHEET)!.getCell("D2").text).toBe("Approved words.");
    expect(book.getWorksheet(SHEET)!.getCell("D3").text).toBe("Drafted words.");
    expect(await copyIdOf(await JSZip.loadAsync(fs.readFileSync(r.path)))).toBe(r.copy_id);
    const kinds = db.select().from(workflow_events).all().map((e) => e.event_type);
    expect(kinds).toContain("export.xlsx_working_copy");
    expect(kinds).not.toContain("export.xlsx_filled");
    // The buyer's original is never touched.
    expect(sha(item.storage_reference)).toBe(item.checksum);
  });

  it("a final fill after a working copy is a new file, never the working copy", async () => {
    const { db, rfp_id, item } = await seed([{ text: "Approved words." }, null, null, null]);
    const working = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const final = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { reuse: true });
    expect(final.path).not.toBe(working.path);
    expect(final.copy_id).toBeUndefined();
    expect(await copyIdOf(await JSZip.loadAsync(fs.readFileSync(final.path)))).toBeNull();
  });
});

describe("bringing an Excel working copy back", () => {
  it("proposes one change per edited answer, with source excel, and changes no answer", async () => {
    const { db, rfp_id, item, ids } = await seed([{ text: "TSI uses role based access control." }, { text: "MFA is enforced." }, { text: "AES-256 at rest." }, { text: "Yearly tests." }]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editKeeping(copy.path, [{ cell: "D3", text: "MFA is enforced for every user." }]);
    const r = await bringBack(db, rfp_id, back);
    expect(r).toMatchObject({ ok: true, found: 4, changed: 1, unchanged: 3 });
    const changes = changesOf(db);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ source: "excel", target_id: ids[1], proposed_text: "MFA is enforced for every user." });
    expect(db.select().from(response_items).where(eq(response_items.requirement_id, ids[1])).all()).toHaveLength(1);
    const imp = db.select().from(document_imports).get()!;
    expect(imp).toMatchObject({ kind: "excel", package_item_id: item.package_item_id });
    // The same file again proposes nothing new.
    const again = await bringBack(db, rfp_id, back);
    expect(again).toMatchObject({ ok: true, changed: 0 });
    expect(changesOf(db)).toHaveLength(1);
  });

  it("keeps bold and lists where the words did not change, and says when it cannot", () => {
    const answer = "**TSI** encrypts data.\n\n- At rest\n- In transit";
    const wrote = "TSI encrypts data.\n\n- At rest\n- In transit";
    expect(placeEdit(answer, wrote, "TSI encrypts all data.\n\n- At rest\n- In transit")).toEqual({ text: "**TSI** encrypts all data.\n\n- At rest\n- In transit", formatting_lost: false });
    const lost = placeEdit("| a | b |\n| - | - |\n| 1 | 2 |", "a b 1 2", "something else entirely");
    expect(lost.formatting_lost).toBe(true);
    expect(FORMATTING_LOST).toMatch(/Excel keeps plain words only/);
  });

  it("finds rows that were sorted and inserted, by the question's words", async () => {
    const { db, rfp_id, item, ids } = await seed([{ text: "A0." }, { text: "A1." }, { text: "A2." }, { text: "A3." }]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editRewriting(copy.path, (sheet) => {
      // A new row near the top, and the encryption row edited after it moved down one.
      sheet.spliceRows(2, 0, ["4.00", "A question the buyer added.", "", ""]);
      sheet.getCell("D5").value = "A2 with more words.";
    });
    const r = await bringBack(db, rfp_id, back);
    expect(r).toMatchObject({ ok: true, changed: 1, unchanged: 3 });
    expect(changesOf(db)[0]).toMatchObject({ target_id: ids[2], proposed_text: "A2 with more words." });
    if (!r.ok) throw new Error(r.message);
    expect(r.excel.items.filter((i) => i.kind === "outside").map((i) => i.cell).sort()).toEqual(["A2", "B2"]);
  });

  it("follows the answers when a column is deleted or inserted, by the header's words", async () => {
    const { db, rfp_id, item, ids } = await seed([{ text: "A0." }, { text: "A1." }, { text: "A2." }, { text: "A3." }]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    // Notes typed in E, then the empty Yes/No column C deleted: the answers now stand in C and the notes in D.
    const deleted = await editRewriting(copy.path, (sheet) => {
      for (let r = 2; r <= 5; r++) sheet.getCell(`E${r}`).value = `My note ${r}.`;
      sheet.getCell("D3").value = "A1 with more words.";
      sheet.spliceColumns(3, 1);
    });
    const r = await bringBack(db, rfp_id, deleted);
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ changed: 1, unchanged: 3 });
    expect(changesOf(db).map((c) => [c.target_id, c.proposed_text])).toEqual([[ids[1], "A1 with more words."]]);
    expect(r.excel.items.filter((i) => i.kind === "outside").map((i) => i.cell).sort()).toEqual(["D2", "D3", "D4", "D5"]);

    // A column inserted before the answers moves them right.
    const inserted = await editRewriting(copy.path, (sheet) => {
      sheet.spliceColumns(2, 0, ["Section", "S1", "S1", "S2", "S2"]);
      sheet.getCell("E4").value = "A2 with more words.";
    });
    const again = await bringBack(db, rfp_id, inserted);
    if (!again.ok) throw new Error(again.message);
    expect(again).toMatchObject({ changed: 1 });
    expect(changesOf(db).find((c) => c.target_id === ids[2])?.proposed_text).toBe("A2 with more words.");
  });

  it("brings back a file whose answers all read as other answers, with a warning above the changes (D-632)", async () => {
    const { db, rfp_id, item } = await seed([{ text: "TSI uses role based access control." }, { text: "MFA is enforced for staff." }, { text: "Data is encrypted with AES-256." }, { text: "A firm tests the network yearly." }]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editRewriting(copy.path, (sheet) => {
      for (let r = 2; r <= 5; r++) sheet.getCell(`D${r}`).value = `Something unrelated number ${r}.`;
    });
    const r = await bringBack(db, rfp_id, back);
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ changed: 4, excel: { too_different: true } });
    expect(excelCopyOutcome(rfp_id, r).message).toBe(`${TOO_DIFFERENT} 4 answers found: 4 changed.`);
    expect(changesOf(db)).toHaveLength(4);
    const uploaded = db.select().from(workflow_events).where(eq(workflow_events.event_type, "document_import.uploaded")).get();
    expect(uploaded?.metadata).toMatchObject({ too_different: true });
  });

  it("lists, and does not propose, a cleared answer, a number, a formula and typing outside the answers", async () => {
    const { db, rfp_id, item, ids } = await seed([{ text: "A0." }, { text: "A1." }, { text: "A2." }, { text: "A3." }]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editRewriting(copy.path, (sheet) => {
      sheet.getCell("D2").value = null;
      sheet.getCell("D3").value = 42;
      sheet.getCell("D4").value = { formula: "1+1", result: 2 };
      sheet.getCell("F5").value = "A note to myself.";
    });
    const r = await bringBack(db, rfp_id, back);
    if (!r.ok) throw new Error(r.message);
    expect(r.changed).toBe(0);
    expect(changesOf(db)).toHaveLength(0);
    expect(r.excel).toMatchObject({ cleared: 1, not_text: 2, outside: 1 });
    // The line and the two lists count the same cells.
    expect(excelCopyOutcome(rfp_id, r).message).toBe("4 answers found: none changed, 3 not brought back, 1 unchanged. 1 other cell to read.");
    expect(r.excel.items.find((i) => i.kind === "cleared")?.requirement_id).toBe(ids[0]);
  });

  it("makes one change for an answer typed in a cell that a question listed twice names, as PECO's read did", async () => {
    const { db, rfp_id, item, ids, original } = await seed([{ text: "A0." }, null, { text: "A2." }, { text: "A3." }]);
    // The same question read twice: a second row naming the same empty cell.
    db.insert(requirements).values({ rfp_id, ordinal: 9, requirement_text: QUESTIONS[1], normalized_requirement: QUESTIONS[1].toLowerCase(), category: "security", source_label: "Q1 again", response_type: "narrative", answer_slot: { sheet: SHEET, cell: "D3", checksum: sha(original) } }).run();
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const r = await bringBack(db, rfp_id, await editKeeping(copy.path, [{ cell: "D3", text: "Typed in Excel." }]));
    expect(r).toMatchObject({ ok: true, changed: 1 });
    expect(changesOf(db).map((c) => [c.target_id, c.proposed_text])).toEqual([[ids[1], "Typed in Excel."]]);
  });

  it("names the earlier bring-back for answers typed into empty cells and brought back twice, never unchanged (PECO)", async () => {
    // As Joana's copy: no drafts yet, two answers typed into empty cells, and the same file brought back again.
    const { db, rfp_id, item, ids } = await seed([null, null, null, null]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editKeeping(copy.path, [{ cell: "D2", text: "Typed one." }, { cell: "D4", text: "Typed two." }]);
    const first = await bringBack(db, rfp_id, back);
    if (!first.ok) throw new Error(first.message);
    expect(first).toMatchObject({ found: 2, changed: 2, unchanged: 0 });
    expect(excelCopyOutcome(rfp_id, first).message).toBe("2 answers found: 2 changed.");

    const again = await bringBack(db, rfp_id, back);
    if (!again.ok) throw new Error(again.message);
    expect(again).toMatchObject({ found: 2, changed: 0, unchanged: 0 });
    expect(again.excel.brought_before).toBe(2);
    expect(changesOf(db)).toHaveLength(2);
    const outcome = excelCopyOutcome(rfp_id, again);
    expect(outcome.message).toBe("2 answers found: 2 brought back before.");
    expect(outcome.href).toBe(`/rfps/${rfp_id}/export/changes/${again.document_import_id}`);
    // Each names the proposal the first file made, which waits on the first file's page.
    const before = again.excel.items.filter((i) => i.kind === "brought_before");
    expect(before.map((i) => i.requirement_id)).toEqual([ids[0], ids[2]]);
    const at = broughtBeforeOf(db, rfp_id, before.map((i) => i.proposed_change_id!));
    expect([...at.values()]).toEqual([
      expect.objectContaining({ decision: "pending", import_id: first.document_import_id }),
      expect.objectContaining({ decision: "pending", import_id: first.document_import_id }),
    ]);
  });

  it("names an edit of a written answer brought back again, by the earlier proposal's decision", async () => {
    const { db, rfp_id, item, ids } = await seed([{ text: "A0." }, { text: "A1." }, { text: "A2." }, { text: "A3." }]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editKeeping(copy.path, [{ cell: "D3", text: "A1 edited." }]);
    const first = await bringBack(db, rfp_id, back);
    if (!first.ok) throw new Error(first.message);
    // Decided since: the same words again name it as rejected, and the wrong-file check still counts four answers.
    db.update(proposed_changes).set({ decision: "rejected" }).run();
    const again = await bringBack(db, rfp_id, back);
    if (!again.ok) throw new Error(again.message);
    expect(again).toMatchObject({ found: 4, changed: 0, unchanged: 3 });
    const [item1] = again.excel.items.filter((i) => i.kind === "brought_before");
    expect(item1.requirement_id).toBe(ids[1]);
    expect(broughtBeforeOf(db, rfp_id, [item1.proposed_change_id!]).get(item1.proposed_change_id!)).toMatchObject({ decision: "rejected", import_id: first.document_import_id });
    expect(excelCopyOutcome(rfp_id, again).message).toBe("4 answers found: 1 brought back before, 3 unchanged.");
  });

  it("gives a cell named twice to the row the copy wrote, though it comes later in the list", async () => {
    const { db, rfp_id, item, ids, original } = await seed([{ text: "A0." }, null, { text: "A2." }, { text: "A3." }]);
    // The second row is the one with an answer, so the copy writes it into D3.
    const again = db.insert(requirements).values({ rfp_id, ordinal: 9, requirement_text: QUESTIONS[1], normalized_requirement: QUESTIONS[1].toLowerCase(), category: "security", source_label: "Q1 again", response_type: "narrative", answer_slot: { sheet: SHEET, cell: "D3", checksum: sha(original) } }).returning().get();
    db.insert(response_items).values({ rfp_id, requirement_id: again.requirement_id, response_text: "A1.", status: "approved", source_content_item_ids: [] }).run();
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const r = await bringBack(db, rfp_id, await editKeeping(copy.path, [{ cell: "D3", text: "A1 edited." }]));
    expect(r).toMatchObject({ ok: true, changed: 1 });
    expect(changesOf(db).map((c) => c.target_id)).toEqual([again.requirement_id]);
    expect(changesOf(db).map((c) => c.target_id)).not.toContain(ids[1]);
  });

  it("matches a copy that lost its id by its words", async () => {
    const { db, rfp_id, item, ids } = await seed([{ text: "A first answer with enough words." }, { text: "A second answer with enough words." }, { text: "A third answer with enough words." }, null]);
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const back = await editRewriting(copy.path, (sheet) => {
      sheet.getCell("D5").value = "Typed into the empty answer.";
    });
    expect(await copyIdOf(await JSZip.loadAsync(back))).toBeNull();
    const r = await bringBack(db, rfp_id, back, "Appendix E (1).xlsx");
    expect(r).toMatchObject({ ok: true, changed: 1 });
    expect(changesOf(db)[0]).toMatchObject({ target_id: ids[3], base_version: 0, proposed_text: "Typed into the empty answer." });
  });

  it("refuses what is not a working copy, saying what to do", async () => {
    const { db, rfp_id, item, original } = await seed([{ text: "A first answer with enough words." }, null, null, null]);
    expect(await bringBack(db, rfp_id, Buffer.from("x"), "answers.csv")).toEqual({ ok: false, message: NOT_XLSX });
    expect(await bringBack(db, rfp_id, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]))).toEqual({ ok: false, message: OLD_OR_LOCKED });
    expect(await bringBack(db, rfp_id, fs.readFileSync(original), "Appendix E.xlsx")).toEqual({ ok: false, message: BLANK_ORIGINAL });
    const final = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana");
    expect(await bringBack(db, rfp_id, fs.readFileSync(final.path), path.basename(final.path))).toEqual({ ok: false, message: FINAL_FILE });
    // A copy whose id Signet never made.
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "joana", { mode: "working" });
    const zip = await JSZip.loadAsync(fs.readFileSync(copy.path));
    const custom = await zip.file("docProps/custom.xml")!.async("string");
    zip.file("docProps/custom.xml", custom.replace(copy.copy_id!, "00000000-0000-0000-0000-000000000000"));
    const forged = await zip.generateAsync({ type: "nodebuffer" });
    expect(await bringBack(db, rfp_id, forged)).toEqual({ ok: false, message: NOT_A_COPY });
    expect(changesOf(db)).toHaveLength(0);
  });
});

describe("matching a sheet that came back", () => {
  const book = (rows: string[][]) => {
    const sheet = new ExcelJS.Workbook().addWorksheet("S");
    rows.forEach((r) => sheet.addRow(r));
    return sheet;
  };
  const HEAD = ["ID", "Question", "Answer"];

  it("places a repeated question by its id, and lists it when the ids do not settle it", () => {
    const ours = book([HEAD, ["1", "Describe your approach.", "a"], ["2", "Comments", "b"], ["3", "Describe staffing.", "c"], ["4", "Comments", "d"]]);
    // The two Comments rows swapped places.
    const theirs = book([HEAD, ["1", "Describe your approach.", "a"], ["4", "Comments", "d"], ["3", "Describe staffing.", "c"], ["2", "Comments", "b"]]);
    const m = matchSheet(ours, theirs)!;
    expect([m.row(3), m.row(5)]).toEqual([5, 3]);
    const noIds = book([["Question", "Answer", "Notes"], ["Describe your approach.", "a", ""], ["Comments", "b", ""], ["Describe staffing.", "c", ""], ["Comments", "d", ""]]);
    const sorted = book([["Question", "Answer", "Notes"], ["Comments", "b", ""], ["Comments", "d", ""], ["Describe staffing.", "c", ""], ["Describe your approach.", "a", ""]]);
    const n = matchSheet(noIds, sorted)!;
    expect([n.row(3), n.row(5)]).toEqual([null, null]);
    expect(n.row(4)).toBe(4);
  });

  it("places a question asked on several rows with one id by the rest of each row's words, as PECO's questionnaire asks", () => {
    const PECO = ["QUESTION NUMBER", "QUESTION TITLE", "RESPONSE OPTIONS", "RESPONSE TO QUESTION", ""];
    const ask = "Please identify one individual to be the lead contact.";
    const ours = book([PECO, ["1", ask, "Contact Person", "", ""], ["1", ask, "Position Title", "", ""], ["1", ask, "Phone Number", "", ""], ["2", "Company legal name.", "Company Name", "", ""]]);
    // Two answers typed, and a word typed in an empty cell beside the second row, as Joana did.
    const theirs = book([PECO, ["1", ask, "Contact Person", "Jane Doe", ""], ["1", ask, "Position Title", "Director", "TEST"], ["1", ask, "Phone Number", "", ""], ["2", "Company legal name.", "Company Name", "", ""]]);
    const m = matchSheet(ours, theirs)!;
    expect([m.row(2), m.row(3), m.row(4), m.row(5)]).toEqual([2, 3, 4, 5]);
    // Sorted by the response options, each row still finds its own.
    const sorted = book([PECO, ["2", "Company legal name.", "Company Name", "", ""], ["1", ask, "Contact Person", "Jane Doe", ""], ["1", ask, "Phone Number", "", ""], ["1", ask, "Position Title", "Director", ""]]);
    const s = matchSheet(ours, sorted)!;
    expect([s.row(2), s.row(3), s.row(4), s.row(5)]).toEqual([3, 5, 4, 2]);
  });

  it("reads a heading below an inserted row as the same heading, not as typing", () => {
    const ours = book([HEAD, ["", "Section A", ""], ["1", "Describe your approach.", "a"], ["", "Section B", ""], ["2", "Describe staffing.", "b"]]);
    const theirs = book([HEAD, ["", "A row a person added", ""], ["", "Section A", ""], ["1", "Describe your approach.", "a"], ["", "Section B", ""], ["2", "Describe staffing.", "b"]]);
    const m = matchSheet(ours, theirs)!;
    expect(m.row(3)).toBe(4);
    expect(m.ourRow(5)).toBe(4);
    expect(m.ourRow(3)).toBe(2);
  });
});

describe("marks in a working copy (D-593)", () => {
  const MARKS = (row: number) => ({ fully: `C${row}`, partial: `C${row}`, no: `C${row}`, one_cell: true as const, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } });

  async function seedList() {
    const db: Db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Marks back RFP", issuer_name: "Sample Health", lifecycle_state: "drafting", support_tier: "white_glove", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    const bytes = await complianceListWorkbook();
    const original = path.join(tmp, `${rfp.rfp_id}-Vendor Questions.xlsx`);
    fs.writeFileSync(original, bytes);
    const checksum = sha(bytes);
    const item = db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Vendor Questions.xlsx", normalized_display_name: "Vendor Questions.xlsx", document_type: "questionnaire", captured_by: "test", storage_reference: original, checksum }).returning().get();
    const words = ["Confirm that you have read the terms of this request.", "Give the legal name of your company.", "Describe how you keep the data of patients safe."];
    const ids = words.map((q, i) => {
      const r = db
        .insert(requirements)
        .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: q, normalized_requirement: q.toLowerCase(), category: "general", source_label: `0.0${i + 1}`, answer_slot: { sheet: COMPLIANCE_LIST.answers, cell: `D${i + 7}`, checksum, marks: MARKS(i + 7) } })
        .returning()
        .get();
      db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: `Answer ${i + 1} in our own words.`, status: "drafted" }).run();
      return r.requirement_id;
    });
    madeDirs.push(exportDir(rfp.rfp_id), path.join(process.cwd(), "data", "uploads", rfp.rfp_id));
    db.insert(people).values({ person_id: "writer.one", name: "Pat Writer" }).run();
    return { db, rfp_id: rfp.rfp_id, item, ids };
  }
  const WRITER = { person_id: "p-w", actor_id: "writer.one", role: "writer" as const, via: "button" as const, correlation_id: "c-m" };

  it("carries each row's mark, offers a mark changed in Excel without setting it, and lists one it cannot read", async () => {
    const { db, rfp_id, item, ids } = await seedList();
    setSheetMark(db, WRITER, { rfp_id, requirement_id: ids[0], mark: "fully" });
    const copy = await fillQuestionnaire(db, rfp_id, item.package_item_id, "writer.one", { mode: "working" });
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(copy.path);
    expect(["C7", "C8", "C9"].map((c) => book.getWorksheet(COMPLIANCE_LIST.answers)!.getCell(c).text)).toEqual(["Fully Compliant", "", ""]);
    // Someone chooses in Signet after the copy was made: the file and Signet both changed row 0.01.
    setSheetMark(db, WRITER, { rfp_id, requirement_id: ids[0], mark: "partial" });
    const back = (await writeCells(fs.readFileSync(copy.path), [
      { sheet: COMPLIANCE_LIST.answers, cell: "C7", text: "Non-Compliant" },
      { sheet: COMPLIANCE_LIST.answers, cell: "C8", text: "Maybe" },
      { sheet: COMPLIANCE_LIST.answers, cell: "C9", text: "partially compliant" },
    ])).file;
    const r = await importExcelCopy(db, { rfp_id, file_name: "WORKING COPY - Vendor Questions.xlsx", buffer: back, actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, changed: 0 });
    const excel = (r as Extract<typeof r, { ok: true }>).excel;
    expect(excel.marks).toEqual([
      { requirement_id: ids[0], sheet: COMPLIANCE_LIST.answers, cell: "C7", mark: "no", base: "fully", now: "partial" },
      { requirement_id: ids[2], sheet: COMPLIANCE_LIST.answers, cell: "C9", mark: "partial", base: null, now: null },
    ]);
    expect(excel.items.map((i) => `${i.kind}:${i.cell}`)).toEqual(["mark_unreadable:C8"]);
    // Nothing is set until a person uses a mark.
    expect(db.select().from(requirements).all().map((q) => q.sheet_mark)).toEqual(["partial", null, null]);
    expect(excelCopyOutcome(rfp_id, r as Extract<typeof r, { ok: true }>).message).toBe("3 answers found: none changed, 3 unchanged. 2 marks in the file differ from Signet's. 1 other cell to read.");
    // The page reads each against the row now; a mark used drops its press.
    const view = marksBackView(db, rfp_id, excel);
    expect(view.map((v) => [v.label, v.word, v.now_word, v.changed_since])).toEqual([["0.01", "Non-Compliant", "Partially Compliant", true], ["0.03", "Partially Compliant", null, false]]);
    setSheetMark(db, WRITER, { rfp_id, requirement_id: ids[2], mark: "partial" });
    expect(marksBackView(db, rfp_id, excel)[1]).toMatchObject({ now: "partial", now_word: "Partially Compliant" });
  });

  it("brings nothing back for a mark the file kept, and leaves Additional cost out of the copy", () => {
    const row = { requirement_id: "r1", answer_slot: { sheet: "S", cell: "D2", marks: { partial: "A2", fully: "B2", no: "C2", cost: "E2" } }, sheet_mark: "fully", sheet_cost: true, status: "drafted" } as never;
    const wrote = (c: string) => (c === "B2" ? "X" : "");
    const read = readMarks([row], [{ requirement_id: "r1", sheet: "S", cells: ["A2", "B2", "C2"], base: "fully" }], (_s, c) => ({ address: c, text: c === "B2" ? "x" : "", kept: wrote(c) }));
    expect(read).toEqual({ changed: [], listed: [], read: ["S!A2", "S!B2", "S!C2"] });
    const two = readMarks([row], [{ requirement_id: "r1", sheet: "S", cells: ["A2", "B2", "C2"], base: "fully" }], (_s, c) => ({ address: c, text: c === "C2" ? "" : "X", kept: wrote(c) }));
    expect(two.listed.map((i) => i.kind)).toEqual(["mark_unreadable"]);
  });

  it("offers nothing when Signet's mark changed after the copy was made and the file kept the copy's mark", () => {
    // Marked Fully, the copy made, then changed to No in Signet; the file comes back as the copy wrote it.
    const row = { requirement_id: "r1", answer_slot: { sheet: "S", cell: "D2", marks: { partial: "A2", fully: "B2", no: "C2" } }, sheet_mark: "no", sheet_cost: null, status: "drafted" } as never;
    const same = (c: string) => (c === "B2" ? "X" : "");
    const read = readMarks([row], [{ requirement_id: "r1", sheet: "S", cells: ["A2", "B2", "C2"], base: "fully" }], (_s, c) => ({ address: c, text: same(c), kept: same(c) }));
    expect(read.changed).toEqual([]);
    // The same, with the kept-copy check off (the cell reads as edited): the base check alone still offers nothing.
    const base = readMarks([row], [{ requirement_id: "r1", sheet: "S", cells: ["A2", "B2", "C2"], base: "fully" }], (_s, c) => ({ address: c, text: same(c), kept: "edited" }));
    expect(base.changed).toEqual([]);
  });

  it("brings nothing from a mark cell nobody touched, whatever it holds", () => {
    const row = { requirement_id: "r1", answer_slot: { sheet: "S", cell: "D2", marks: { partial: "C2", fully: "C2", no: "C2", one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } } }, sheet_mark: null, sheet_cost: null, status: "drafted" } as never;
    const read = readMarks([row], [{ requirement_id: "r1", sheet: "S", cells: ["C2"], base: null }], () => ({ address: "C2", text: "Select one", kept: "Select one" }));
    expect(read).toEqual({ changed: [], listed: [], read: ["S!C2"] });
    const typed = readMarks([row], [{ requirement_id: "r1", sheet: "S", cells: ["C2"], base: null }], () => ({ address: "C2", text: "Not sure", kept: "Select one" }));
    expect(typed.listed.map((i) => i.kind)).toEqual(["mark_unreadable"]);
  });
});
