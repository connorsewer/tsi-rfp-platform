import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { runAction } from "@/lib/actions/define";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { PRICING_SET_BY_BUYER, REQUIREMENT_TABS, requirementTabsWorkbook } from "@/lib/ingest/__fixtures__/requirement-tabs";
import { njngLikeWorkbook } from "@/lib/export/__fixtures__/njng-like";
import { decomposeRequirements } from "@/lib/extract/requirements";
import { editRequirement } from "@/lib/extract/edit";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { exportPage } from "@/lib/export/export-page";
import { exportDir } from "@/lib/export/paths";
import { approveResponse, editResponse, restoreVersion, writeResponse } from "@/lib/review/states";
import { readView, VIEWS } from "@/lib/ask/views";
import { answerDetail } from "./answers";
import { ANSWER_FIELD_ACTIONS } from "./answer-field-actions";
import { fieldSetPreview } from "./answer-fields";

const NEIL: Principal = { person_id: "p-neil", actor_id: "neil", role: "writer", via: "button", correlation_id: "c-1" };
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** A buyer's workbook on disk, read as the app reads it: every row a question (the stub's reading), each with its cells. */
async function read(bytes: Buffer, name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "answer-fields-"));
  dirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Fields test", issuer_name: "Sample Buyer", lifecycle_state: "drafting", support_tier: "white_glove" }).returning().get();
  dirs.push(exportDir(rfp.rfp_id));
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, document_type: "questionnaire", captured_by: "test", storage_reference: file, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", checksum: crypto.createHash("sha256").update(bytes).digest("hex") })
    .returning()
    .get();
  const readAgain = (c: string) => decomposeRequirements(db, createExtractStubGateway(), rfp.rfp_id, c);
  await readAgain("c1");
  const row = (text: string) => db.select().from(requirements).where(eq(requirements.requirement_text, text)).get()!;
  return { db, rfp_id: rfp.rfp_id, item, row, readAgain };
}

const tabs = async () => read(await requirementTabsWorkbook(), "Requirement Tabs.xlsx");

async function cellsOf(file: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return (sheet: string, cell: string) => {
    const v = wb.getWorksheet(sheet)!.getCell(cell).value;
    return v === null || v === undefined ? "" : String(v);
  };
}

type Ctx = Awaited<ReturnType<typeof tabs>>;
const newest = (db: Db, requirement_id: string) => db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).all().sort((a, b) => b.version - a.version)[0];

/** The person writes the answer, then fills each field on Draft, each a version of its own. */
async function answer(c: Ctx, text: string, words: string, fields: Record<string, string> = {}) {
  const q = c.row(text);
  expect(writeResponse(c.db, { rfp_id: c.rfp_id, requirement_id: q.requirement_id, response_text: words, actor_id: "neil" }).ok).toBe(true);
  for (const [cell, value] of Object.entries(fields)) {
    const r = await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, NEIL, { rfp_id: c.rfp_id, requirement_id: q.requirement_id, version: newest(c.db, q.requirement_id).version, cell, value }, { db: c.db });
    expect(r).toMatchObject({ ok: true });
  }
  return q;
}

/** The Filing fees row, whose fee cell the buyer filled: the row's words include what the buyer wrote beside them. */
const filingFees = (c: Ctx) => c.db.select().from(requirements).all().find((r) => r.requirement_text.startsWith("Filing fees"))!;

const approve = (c: Ctx, requirement_id: string) => expect(approveResponse(c.db, { response_item_id: newest(c.db, requirement_id).response_item_id, actor_id: "neil" }).ok).toBe(true);

describe("a row's other cells in the buyer's spreadsheet (D-563)", () => {
  it("fills B, C and D of a references row and C and D of a pricing row, and nothing else", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines", { C4: "Birch Water District", D4: "Cobalt Credit Union" });
    const small = await answer(c, "Collecting small balances", "We work each account in date order.", { C4: "18% of what we collect" });
    approve(c, customer.requirement_id);
    approve(c, small.requirement_id);

    const fill = await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id);
    const at = await cellsOf(fill.path);
    expect(fill.written.map((w) => `${w.sheet}!${w.cell}`).sort()).toEqual([`${REQUIREMENT_TABS.references}!B4`, `${REQUIREMENT_TABS.references}!C4`, `${REQUIREMENT_TABS.references}!D4`, `${REQUIREMENT_TABS.pricing}!C4`, `${REQUIREMENT_TABS.pricing}!D4`].sort());
    expect(["B4", "C4", "D4"].map((x) => at(REQUIREMENT_TABS.references, x))).toEqual(["Avery Freight Lines", "Birch Water District", "Cobalt Credit Union"]);
    expect(["C4", "D4"].map((x) => at(REQUIREMENT_TABS.pricing, x))).toEqual(["18% of what we collect", "We work each account in date order."]);
    // The buyer's own cells stay as the buyer sent them.
    expect(["A3", "C3", "B5", "C5"].map((x) => at(REQUIREMENT_TABS.references, x))).toEqual(["INFORMATION REQUESTED", "REFERENCE #2", "", ""]);
    expect(at(REQUIREMENT_TABS.pricing, "C5")).toBe("");
  });

  it("shows each field under the buyer's header on Draft and to Ask, marked as the buyer's words, with who set it", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines", { C4: "Birch Water District" });
    const d = answerDetail(c.db, c.rfp_id, customer.requirement_id)!;
    expect(d.requirement.answer_label).toBe("REFERENCE #1");
    expect(d.requirement.fields).toEqual([
      { cell: "C4", label: "REFERENCE #2", value: "Birch Water District", by: "neil", at: expect.any(String) },
      { cell: "D4", label: "REFERENCE #3", value: "", by: null, at: null },
    ]);
    const said = JSON.stringify(await readView(c.db, NEIL, `/rfps/${c.rfp_id}/drafting?requirement=${customer.requirement_id}`, VIEWS));
    expect(said).toContain('"spreadsheet_fields"');
    expect(said).toContain("Birch Water District");
    // The headers are the buyer's: never bare in what Ask reads.
    expect(said).not.toMatch(/"header":"REFERENCE #2"/);
    expect(said).toContain("REFERENCE #2");
  });

  it("a field set is the answer's next version: an approval is cleared, and the words and their checks stay", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines");
    approve(c, customer.requirement_id);
    const before = newest(c.db, customer.requirement_id);
    const r = await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: before.version, cell: "C4", value: "Birch Water District" }, { db: c.db });
    expect(r).toMatchObject({ ok: true, version: 2 });
    const after = newest(c.db, customer.requirement_id);
    expect(after).toMatchObject({ version: 2, response_text: before.response_text, fields: { C4: "Birch Water District" }, edited_by: "neil", owner_approved_by: null });
    expect(after.status).not.toBe("approved");
    // A page that still shows version 1 (someone saved since): the last write wins, on the newest version, keeping what was saved since.
    const joana: Principal = { ...NEIL, person_id: "p-joana", actor_id: "joana" };
    expect(await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, joana, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: 1, cell: "C4", value: "Delta Hospital" }, { db: c.db })).toMatchObject({ ok: true, version: 3 });
    expect(newest(c.db, customer.requirement_id)).toMatchObject({ version: 3, response_text: before.response_text, fields: { C4: "Delta Hospital" } });
    expect(answerDetail(c.db, c.rfp_id, customer.requirement_id)!.requirement.fields[0]).toMatchObject({ value: "Delta Hospital", by: "joana" });
    // A cell the row does not have is refused in a sentence.
    expect(await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: 3, cell: "E4", value: "x" }, { db: c.db })).toMatchObject({ ok: false, message: expect.stringContaining("no cell E4") });
    // Undo on the page sets the value from before, as the next version.
    expect(await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: 3, cell: "C4", value: "" }, { db: c.db })).toMatchObject({ ok: true, version: 4 });
    expect(newest(c.db, customer.requirement_id).fields).toBeNull();
  });

  it("keeps the fields on every new version: an edit, a restore of a version that had them, and a second field", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines", { C4: "Birch Water District" });
    const v2 = newest(c.db, customer.requirement_id);
    const edited = editResponse(c.db, { response_item_id: v2.response_item_id, response_text: "Avery Freight Lines, Inc.", actor_id: "neil" });
    expect(edited.ok && edited.response_item.fields).toEqual({ C4: "Birch Water District" });
    await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: 3, cell: "D4", value: "Cobalt Credit Union" }, { db: c.db });
    expect(newest(c.db, customer.requirement_id)).toMatchObject({ version: 4, response_text: "Avery Freight Lines, Inc.", fields: { C4: "Birch Water District", D4: "Cobalt Credit Union" } });
    // Version 2 differs from the newest by its words: bringing back its words keeps the newest version's fields, so D4,
    // filled after version 2, is not emptied.
    const back = restoreVersion(c.db, { response_item_id: v2.response_item_id, actor_id: "neil" });
    expect(back.ok && [back.response_item.version, back.response_item.response_text, back.response_item.fields]).toEqual([5, "Avery Freight Lines", { C4: "Birch Water District", D4: "Cobalt Credit Union" }]);
    // D4 is emptied; version 5 has the same words and differs by its cells, so bringing it back brings back its cells.
    await runAction(ANSWER_FIELD_ACTIONS.answer_field_set, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: 5, cell: "D4", value: "" }, { db: c.db });
    expect(newest(c.db, customer.requirement_id)).toMatchObject({ version: 6, fields: { C4: "Birch Water District" } });
    const restored = restoreVersion(c.db, { response_item_id: back.ok ? back.response_item.response_item_id : "", actor_id: "neil" });
    expect(restored.ok && [restored.response_item.response_text, restored.response_item.fields]).toEqual(["Avery Freight Lines", { C4: "Birch Water District", D4: "Cobalt Credit Union" }]);
  });

  it("takes a field off the row: it is not written, it stays off when the file is read again, and Undo puts it back", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines", { C4: "Birch Water District", D4: "Cobalt Credit Union" });
    approve(c, customer.requirement_id);
    await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id, "export.fillQuestionnaire", { reuse: true });
    expect((await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id, "export.fillQuestionnaire", { reuse: true })).reused).toBeDefined();
    const off = (await runAction(ANSWER_FIELD_ACTIONS.answer_field_off, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, cell: "D4" }, { db: c.db })) as { ok: boolean; batch: string };
    expect(off).toMatchObject({ ok: true, batch: expect.any(String) });
    expect(c.row("Customer").answer_slot?.fields).toEqual([{ cell: "C4", label: "REFERENCE #2" }]);
    // The approval stands: the words and values did not change, only where Signet writes.
    expect(newest(c.db, customer.requirement_id).status).toBe("approved");

    // Taking a cell off changes the file, so the download is a new file, not the one made before.
    const fill = await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id, "export.fillQuestionnaire", { reuse: true });
    expect(fill.reused).toBeUndefined();
    expect(fill.written.map((w) => w.cell)).toEqual(["B4", "C4"]);
    expect((await cellsOf(fill.path))(REQUIREMENT_TABS.references, "D4")).toBe("");

    await c.readAgain("c2");
    expect(c.row("Customer").answer_slot?.fields).toEqual([{ cell: "C4", label: "REFERENCE #2" }]);
    // Another row's fields are the reader's still.
    expect(c.row("Address").answer_slot?.fields).toEqual([{ cell: "C5", label: "REFERENCE #2" }, { cell: "D5", label: "REFERENCE #3" }]);

    expect(await runAction(ANSWER_FIELD_ACTIONS.answer_field_off_undo, NEIL, { rfp_id: c.rfp_id, batch: off.batch }, { db: c.db })).toMatchObject({ ok: true });
    expect(c.row("Customer").answer_slot?.fields).toEqual([{ cell: "C4", label: "REFERENCE #2" }, { cell: "D4", label: "REFERENCE #3" }]);
    const refill = await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id, "export.fillQuestionnaire", { reuse: true });
    expect(refill.reused).toBeUndefined();
    expect((await cellsOf(refill.path))(REQUIREMENT_TABS.references, "D4")).toBe("Cobalt Credit Union");
  });

  it("taking a field off leaves the two reads' question about the row open, and its Undo puts back no other correction", async () => {
    const c = await tabs();
    const customer = c.row("Customer");
    c.db.update(requirements).set({ second_read_kind: "instruction" }).where(eq(requirements.requirement_id, customer.requirement_id)).run();
    expect(await runAction(ANSWER_FIELD_ACTIONS.answer_field_off, NEIL, { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, cell: "D4" }, { db: c.db })).toMatchObject({ ok: true });
    expect(c.row("Customer").second_read_kind).toBe("instruction");

    const address = c.row("Address");
    const edit = editRequirement(c.db, { rfp_id: c.rfp_id, requirement_id: address.requirement_id, actor_id: "neil", text: "Mailing address", label: address.source_label, mandatory_level: address.mandatory_level, kind: address.kind, heading_level: address.heading_level });
    expect(edit.ok).toBe(true);
    expect(await runAction(ANSWER_FIELD_ACTIONS.answer_field_off_undo, NEIL, { rfp_id: c.rfp_id, batch: (edit as { batch: string }).batch }, { db: c.db })).toMatchObject({ ok: false });
    expect(c.db.select().from(requirements).where(eq(requirements.requirement_id, address.requirement_id)).get()!.requirement_text).toBe("Mailing address");
  });

  it("lists rows whose fields are empty on Export, and still fills the file", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines", { C4: "Birch Water District" });
    approve(c, customer.requirement_id);
    // Customer leaves D4 empty; the rows with no answer yet are counted as open, not here.
    expect(exportPage(c.db, c.rfp_id)!.emptyFields).toBe(1);
    const fill = await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id);
    expect(fill.written.map((w) => w.cell)).toEqual(["B4", "C4"]);
  });

  it("gives no box for a cell where the buyer already put words, and keeps the box on the rows where it is empty", async () => {
    const c = await tabs();
    const filing = filingFees(c);
    expect(filing.answer_slot).toMatchObject({ sheet: REQUIREMENT_TABS.pricing, cell: "D6" });
    expect(filing.answer_slot?.fields).toBeUndefined();
    expect(answerDetail(c.db, c.rfp_id, filing.requirement_id)!.requirement.fields).toEqual([]);
    expect(c.row("Collecting large balances").answer_slot?.fields).toEqual([{ cell: "C5", label: "Fee Structure & Rate" }]);
  });

  it("never writes over the buyer's words in a field cell: the fill leaves the cell and says so, and writes the rest", async () => {
    const c = await tabs();
    const filing = filingFees(c);
    // A row read before the reader knew the cell held words still names it as a field.
    c.db.update(requirements).set({ answer_slot: { ...filing.answer_slot!, label: "COMMENT", fields: [{ cell: "C6", label: "Fee Structure & Rate" }] } }).where(eq(requirements.requirement_id, filing.requirement_id)).run();
    await answer(c, filing.requirement_text, "We pass filing fees through at cost.", { C6: "At cost" });
    approve(c, filing.requirement_id);

    const fill = await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id);
    const at = await cellsOf(fill.path);
    expect([at(REQUIREMENT_TABS.pricing, "C6"), at(REQUIREMENT_TABS.pricing, "D6")]).toEqual([PRICING_SET_BY_BUYER, "We pass filing fees through at cost."]);
    expect(fill.written.map((w) => w.cell)).toEqual(["D6"]);
    expect(fill.unslotted).toEqual([expect.objectContaining({ requirement_id: filing.requirement_id, reason: "Fee Structure & Rate (C6) holds the buyer's words, so Signet left it." })]);
  });

  it("shows the value now in the cell beside the new one on Ask's card", async () => {
    const c = await tabs();
    const customer = await answer(c, "Customer", "Avery Freight Lines", { C4: "Birch Water District" });
    const at = { rfp_id: c.rfp_id, requirement_id: customer.requirement_id, version: newest(c.db, customer.requirement_id).version, cell: "C4" };
    const change = fieldSetPreview(c.db, { ...at, value: "Delta Hospital" });
    expect(change).toMatchObject({ shows: { field: "REFERENCE #2", before: "Birch Water District", after: "Delta Hospital" } });
    expect("says" in change && change.says).toMatch(/from “Birch Water District” to “Delta Hospital”/);
    const empty = fieldSetPreview(c.db, { ...at, value: "" });
    expect(empty).toMatchObject({ shows: { before: "Birch Water District", after: "" } });
    expect("says" in empty && empty.says).toContain("“Birch Water District”");
    const first = fieldSetPreview(c.db, { ...at, cell: "D4", value: "Cobalt Credit Union" });
    expect(first).toMatchObject({ shows: { before: "", after: "Cobalt Credit Union" } });
    expect("says" in first && first.says).toContain("empty now");
  });

  it("leaves a sheet with one answer cell per row as it was: no fields, and the same cells filled", async () => {
    const c = await read(await njngLikeWorkbook(), "Appendix 1.xlsx");
    const slots = c.db.select().from(requirements).all().flatMap((r) => (r.answer_slot ? [r.answer_slot] : []));
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) expect(Object.keys(s)).not.toEqual(expect.arrayContaining(["fields"]));
    for (const s of slots) expect(s.label).toBeUndefined();
    const q = c.db.select().from(requirements).all().find((r) => r.answer_slot)!;
    expect(writeResponse(c.db, { rfp_id: c.rfp_id, requirement_id: q.requirement_id, response_text: "We do.", actor_id: "neil" }).ok).toBe(true);
    approve(c as unknown as Ctx, q.requirement_id);
    const fill = await fillQuestionnaire(c.db, c.rfp_id, c.item.package_item_id);
    expect(fill.written.map((w) => `${w.sheet}!${w.cell}`)).toEqual([`${q.answer_slot!.sheet}!${q.answer_slot!.cell}`]);
    expect(answerDetail(c.db, c.rfp_id, q.requirement_id)!.requirement).toMatchObject({ fields: [], answer_label: null });
  });
});
