/**
 * D-505 shots only (not part of the app). Run on the UI fixture after its seed. Saskatchewan gets a
 * buyer's spreadsheet with four of its questions, an Excel working copy of it, and that copy brought
 * back with one answer edited, one emptied and one note typed outside the answers, then the same file
 * brought back again. Nothing calls a model.
 *
 *   DATABASE_PATH=<fixture db> npx tsx scripts/seed-excel-back-shots.ts
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { content_items, package_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { importExcelCopy } from "@/lib/export/excel-back";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { writeCells } from "@/lib/export/xlsx-cells";

async function main() {
  // Never the live database: shots seed demo rows, so only a scratch file named on purpose.
  const target = process.env.DATABASE_PATH;
  if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite") || process.env.RAILWAY_ENVIRONMENT) {
    console.error("Set DATABASE_PATH to a scratch fixture file. The live database is never seeded.");
    process.exit(1);
  }
  const db = openDb(target);
  const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.includes("Saskatchewan"))!;
  // The fixture answers one question; three more get drafted words, so the copy has four answers.
  // The fixture's questionnaire row has no file on this machine; it gets one made here, with four of the questions read from it.
  const item = db.select().from(package_items).where(eq(package_items.rfp_id, rfp.rfp_id)).all().find((f) => f.document_type === "questionnaire")!;
  const all = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
  const fileOf = fileOfRows(db, rfp.rfp_id, all);
  const questions = all.filter((r) => r.kind === "question" && fileOf.get(r.requirement_id) === item.package_item_id);
  const answered = latestResponses(db, rfp.rfp_id, { approvedOnly: false });
  const source = db.select().from(content_items).limit(1).get()!;
  const WORDS = ["TSI keeps **every account record** encrypted at rest and in transit.\n\n- AES-256 at rest\n- TLS 1.2 or later in transit", "TSI staff complete privacy training when hired and every year after.", "TSI sends a written report to the Province each month."];
  for (const q of questions.filter((r) => !answered.has(r.requirement_id)).slice(0, 4 - answered.size)) {
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: WORDS.shift()!, status: "drafted", source_content_item_ids: [source.content_item_id] }).run();
  }
  const latest = latestResponses(db, rfp.rfp_id, { approvedOnly: false });
  const rows = questions.filter((r) => latest.has(r.requirement_id)).slice(0, 4);

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Questionnaire");
  sheet.addRow(["ID", "Requirement", "Response"]);
  rows.forEach((r) => sheet.addRow([r.source_label ?? "", r.requirement_text, ""]));
  const dir = path.resolve("data", "shots");
  fs.mkdirSync(dir, { recursive: true });
  const original = path.join(dir, item.original_filename ?? "Questionnaire.xlsx");
  await book.xlsx.writeFile(original);
  const checksum = crypto.createHash("sha256").update(fs.readFileSync(original)).digest("hex");
  db.update(package_items).set({ storage_reference: original, checksum }).where(eq(package_items.package_item_id, item.package_item_id)).run();
  rows.forEach((r, i) => db.update(requirements).set({ answer_slot: { sheet: "Questionnaire", cell: `C${i + 2}`, checksum } }).where(eq(requirements.requirement_id, r.requirement_id)).run());

  const copy = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "nikki.parker", { mode: "working" });
  const edited = latest.get(rows[1].requirement_id)!.response_text.replace(/\.?\s*$/, ". TSI reviews this every year.");
  const back = await writeCells(fs.readFileSync(copy.path), [
    { sheet: "Questionnaire", cell: "C3", text: edited.replace(/\*\*/g, "") },
    { sheet: "Questionnaire", cell: "C4", text: "" },
    { sheet: "Questionnaire", cell: "E5", text: "Check this with Kelsey." },
  ]);
  const r = await importExcelCopy(db, { rfp_id: rfp.rfp_id, package_item_id: item.package_item_id, file_name: "Appendix E - Questionnaire (edited).xlsx", buffer: back.file, actor_id: "joana.silva" });
  if (!r.ok) throw new Error(r.message);
  // The same file brought back again: its edit already waits on the first file's page, and this one says so.
  const again = await importExcelCopy(db, { rfp_id: rfp.rfp_id, package_item_id: item.package_item_id, file_name: "Appendix E - Questionnaire (edited).xlsx", buffer: back.file, actor_id: "joana.silva" });
  if (!again.ok) throw new Error(again.message);
  // A second copy goes out after the first came back, so Send shows Bring back from Excel first.
  await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "nikki.parker", { mode: "working" });
  console.log(`/rfps/${rfp.rfp_id}/export /rfps/${rfp.rfp_id}/export/changes/${r.document_import_id} /rfps/${rfp.rfp_id}/export/changes/${again.document_import_id}`);
}

main();
