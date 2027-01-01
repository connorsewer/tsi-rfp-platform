/**
 * `npx tsx src/lib/ingest/selfcheck.ts`
 * Loads all three demo packages into `data/rfp.sqlite`, runs inventory on
 * Saskatchewan (real gateway if `src/lib/ai-gateway/index.ts` exports one,
 * else the deterministic stub), and prints what happened.
 */
process.loadEnvFile?.(".env"); // CONVENTIONS.keys: keys live only in .env; standalone tsx scripts must load it themselves.
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { openAppDb } from "@/lib/domain/db";
import { document_chunks, package_items } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { loadDemoPackage, type DemoPackageName } from "./demo-load";
import { runInventory } from "./inventory";
import { questionnaireLayoutForFile } from "./text/xlsx";
import { createStubGateway } from "./stub-gateway";

async function resolveGateway(): Promise<AiGateway> {
  if (process.env.INGEST_STUB_GATEWAY) { console.log("[selfcheck] INGEST_STUB_GATEWAY set — using the stub"); return createStubGateway(); }
  const indexPath = path.join(process.cwd(), "src", "lib", "ai-gateway", "index.ts");
  if (fs.existsSync(indexPath)) {
    try {
      const mod: unknown = await import("@/lib/ai-gateway/index");
      const gateway = (mod as { gateway?: AiGateway }).gateway;
      if (gateway) {
        console.log("[selfcheck] using the real AiGateway from src/lib/ai-gateway/index.ts");
        return gateway;
      }
    } catch (err) {
      console.warn(`[selfcheck] src/lib/ai-gateway/index.ts exists but failed to load (${(err as Error).message}); using the stub`);
    }
  }
  console.log("[selfcheck] src/lib/ai-gateway/index.ts not present — using the deterministic stub gateway");
  return createStubGateway();
}

async function main() {
  const db = openAppDb("./data/rfp.sqlite");
  const gateway = await resolveGateway();

  const packages: DemoPackageName[] = ["saskatchewan", "unity", "denver"];
  let saskatchewanRfpId: string | null = null;

  for (const name of packages) {
    console.log(`\n=== ${name} ===`);
    const correlation_id = `selfcheck-${name}-${Date.now()}`;
    const { rfp_id, package_item_ids } = await loadDemoPackage(db, name, { correlation_id, actor_id: "selfcheck" });
    if (name === "saskatchewan") saskatchewanRfpId = rfp_id;

    for (const id of package_item_ids) {
      const item = db.select().from(package_items).where(eq(package_items.package_item_id, id)).get();
      if (!item) continue;
      const chunkCount = db.select().from(document_chunks).where(eq(document_chunks.package_item_id, id)).all().length;
      const pagesOrChunks = item.page_count != null ? `${item.page_count} pages` : `${chunkCount} rows/paragraphs`;
      console.log(
        `  ${item.original_filename ?? "(unnamed)"} | sha256:${(item.checksum ?? "").slice(0, 12)} | ${item.mime_type} | ${pagesOrChunks} | ${chunkCount} chunks`,
      );
    }
  }

  if (saskatchewanRfpId) {
    console.log("\n=== inventory: saskatchewan ===");
    const correlation_id = `selfcheck-inventory-${Date.now()}`;
    try {
      const result = await runInventory(gateway, db, saskatchewanRfpId, correlation_id);
      console.log(`  updated ${result.updated} item(s); ignored filenames: ${result.ignored_filenames.join(", ") || "(none)"}`);
      console.log(`  suspected missing: ${result.suspected_missing.join(", ") || "(none)"}`);
    } catch (err) {
      console.warn(`  inventory skipped: ${(err as Error).name}: ${(err as Error).message.slice(0, 200)}`);
    }
  }

  console.log("\n=== Appendix E layout guess (blanked copy) ===");
  const blankPath = path.join("data", "demo", "appendix-e-blank.xlsx");
  const layouts = await questionnaireLayoutForFile(blankPath);
  for (const l of layouts) {
    console.log(
      `  ${l.sheet}: header row ${l.header_row}, id col ${l.id_column ?? "-"}, question col ${l.question_column_letter}, answer col ${l.answer_column_letter ?? "none"}, yes/no col ${l.yes_no_column ?? "-"}, ${l.question_rows.length} question rows of ${l.row_count}`,
    );
  }

  console.log("\n=== other questionnaire layouts ===");
  for (const item of db.select().from(package_items).all()) {
    if (!item.mime_type?.includes("spreadsheetml") || item.original_filename?.startsWith("RFP-26-26")) continue;
    for (const l of await questionnaireLayoutForFile(item.storage_reference)) {
      console.log(`  ${item.original_filename} / ${l.sheet}: header row ${l.header_row}, question col ${l.question_column_letter}, answer col ${l.answer_column_letter ?? "none"}, ${l.question_rows.length} question rows`);
    }
  }

  console.log("\n=== Appendix E blank check ===");
  const answers = JSON.parse(fs.readFileSync(path.join("data", "demo", "appendix-e-answers.json"), "utf8")) as Record<string, string>;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(blankPath);
  let leftover = 0;
  for (const key of Object.keys(answers)) {
    const [sheetName, address] = key.split("!");
    const sheet = workbook.getWorksheet(sheetName);
    const text = sheet ? String(sheet.getCell(address).value ?? "").trim() : "";
    if (text) leftover++;
  }
  console.log(`  ${Object.keys(answers).length} answer cells recorded in appendix-e-answers.json; ${leftover} still non-empty in the blanked copy`);
  // Independent check: no question row on any detected tab still has text in its answer column.
  let remaining = 0;
  for (const l of layouts) {
    const sheet = workbook.getWorksheet(l.sheet);
    if (!sheet || !l.answer_column) continue;
    for (const r of l.question_rows) if (String(sheet.getRow(r).getCell(l.answer_column).value ?? "").trim()) remaining++;
  }
  console.log(`  ${remaining} question rows still carry answer text across ${layouts.length} detected tabs (must be 0)`);
  if (remaining > 0 || Object.keys(answers).length < 20) { console.error("SELFCHECK FAILED: Appendix E blanking incomplete"); process.exit(1); }

  console.log("\nselfcheck done.");
}

main().catch((err) => {
  console.error("SELFCHECK FAILED:", err);
  process.exit(1);
});
