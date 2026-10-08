import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import type { Db } from "@/lib/domain/db";
import { package_items, rfp_opportunities } from "@/lib/domain/schema";
import type { LineOfBusiness } from "@/lib/domain/enums";
import type { PACKAGE_SOURCE_TYPE } from "@/lib/domain/enums";
import { entityForLine } from "@/lib/rfp/entity";
import { addPackageItems } from "./store";
import { extractText } from "./extract-text";
import { cellText, sheetLayout } from "./text/xlsx";
import { recordEvent } from "@/lib/domain/events";

export type DemoPackageName = "saskatchewan" | "unity" | "denver";

const DEMO_BASE = path.join(
  os.homedir(),
  "Documents/Claude Cowork/TSI Marketing/projects/2026-06_rfp-tool/source/nikki-provided/2026-09-22_onedrive/00 - 2026 RFPs",
);

interface DemoFileSpec {
  filename: string;
  source_type: (typeof PACKAGE_SOURCE_TYPE)[number];
  /** TSI's own prior-response output, not part of the client's solicitation (WO-ingest step 8). */
  reference?: boolean;
}

interface DemoPackageSpec {
  rfp_name: string;
  issuer_name: string;
  line_of_business: LineOfBusiness;
  dir: string;
  files: DemoFileSpec[];
  /** Saskatchewan only: the questionnaire is already filled in with TSI's answers and needs blanking first. */
  appendixEFilename?: string;
}

// Where a file's role is ambiguous from the work order (Denver's Attachment G/I each
// have both a blank client form and TSI's filled version, or a pdf/xlsx pair with no
// "TSI Response" naming to tell them apart), one representative copy is loaded rather
// than every variant, to keep the demo package readable. Noted in the builder report.
const PACKAGES: Record<DemoPackageName, DemoPackageSpec> = {
  saskatchewan: {
    rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services",
    issuer_name: "Saskatchewan Government Insurance",
    line_of_business: "TSI_CANADA",
    dir: path.join(DEMO_BASE, "Government", "Saskatchewan Government Insurance"),
    files: [
      { filename: "Additional Documents.pdf", source_type: "portal_download" },
      { filename: "Appendix B Pricing Form.docx", source_type: "portal_download" },
      { filename: "Appendix D Submission Form.pdf", source_type: "portal_download" },
      {
        filename: "TSI Canada Response to Saskatchewan Government Insurance RFP 26-26 Collections Services.pdf",
        source_type: "manual_upload",
        reference: true,
      },
    ],
    appendixEFilename: "RFP-26-26 Appendix E - Response Form Final.xlsx",
  },
  unity: {
    rfp_name: "Unity Health Primary & Secondary Bad Debt RFP",
    issuer_name: "Unity Health",
    line_of_business: "HCRCM",
    dir: path.join(DEMO_BASE, "Healthcare", "Unity Health"),
    files: [
      { filename: "Unity Health RFP Questionnaire - 2026_Transworld Systems Inc..xlsx", source_type: "portal_download" },
      { filename: "TSI Response to Unity Health Primary & Secondary Bad Debt RFP.pdf", source_type: "manual_upload", reference: true },
    ],
  },
  denver: {
    rfp_name: "Denver Health RFP No. 1190 AR Outsourcing",
    issuer_name: "Denver Health",
    line_of_business: "HCRCM",
    dir: path.join(DEMO_BASE, "Healthcare", "Denver Health", "Final"),
    files: [
      { filename: "Attachment F - DHHA IT Security Risk Stratification Questionnaire.xlsx", source_type: "portal_download" },
      { filename: "Attachment G.pdf", source_type: "portal_download" },
      { filename: "Attachment G - Simplified Cost Breakdown 3_TSI Response.docx", source_type: "manual_upload", reference: true },
      { filename: "Attachment I - DHHA Vendor Supplier Add Change Form.pdf", source_type: "portal_download" },
      { filename: "TSI Response to Denver Health RFP No. 1190 Accounts Receivable (AR) Outsourcing.docx", source_type: "manual_upload", reference: true },
      { filename: "TSI Response to Denver Health RFP No. 1190 Accounts Receivable (AR) Outsourcing.pdf", source_type: "manual_upload", reference: true },
    ],
  },
};

export interface LoadDemoPackageResult {
  rfp_id: string;
  package_item_ids: string[];
}

export async function loadDemoPackage(db: Db, name: DemoPackageName, opts: { correlation_id: string; actor_id?: string } = { correlation_id: `demo-load-${Date.now()}` }): Promise<LoadDemoPackageResult> {
  const spec = PACKAGES[name];
  const actor_id = opts.actor_id ?? "demo-load";
  const correlation_id = opts.correlation_id;

  // Idempotent: a second click in a rehearsal must not create a second RFP (day-1 review C6).
  const already = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_name, spec.rfp_name)).get();
  if (already) {
    const ids = db.select({ id: package_items.package_item_id }).from(package_items).where(eq(package_items.rfp_id, already.rfp_id)).all();
    return { rfp_id: already.rfp_id, package_item_ids: ids.map((r) => r.id) };
  }
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: spec.rfp_name, issuer_name: spec.issuer_name, line_of_business: spec.line_of_business, entity: entityForLine(spec.line_of_business) })
    .returning()
    .get();
  recordEvent(db, { correlation_id, rfp_id: rfp.rfp_id, event_type: "rfp.created", actor_type: "system", actor_id, metadata: { demo_package: name } });

  const package_item_ids: string[] = [];

  for (const file of spec.files) {
    const [row] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ path: path.join(spec.dir, file.filename), original_filename: file.filename, source_type: file.source_type, captured_by: actor_id }],
      { correlation_id, actor_type: "system" },
    );
    if (file.reference) {
      // TSI's own output, not the client's solicitation: tag it directly and keep it
      // out of inventory's AI classification input (inventory.ts excludes "reference").
      db.update(package_items)
        .set({ document_type: "tsi_prior_response", version_status: "reference", required_for_response: false })
        .where(eq(package_items.package_item_id, row.package_item_id))
        .run();
    }
    package_item_ids.push(row.package_item_id);
  }

  if (spec.appendixEFilename) {
    const blanked = await blankAppendixE(spec.dir, spec.appendixEFilename);
    const [row] = await addPackageItems(
      db,
      rfp.rfp_id,
      [{ buffer: blanked.buffer, original_filename: spec.appendixEFilename, source_type: "portal_download", captured_by: actor_id }],
      { correlation_id, actor_type: "system" },
    );
    package_item_ids.push(row.package_item_id);
  }

  for (const package_item_id of package_item_ids) {
    await extractText(db, package_item_id, { correlation_id, actor_type: "system" });
  }

  return { rfp_id: rfp.rfp_id, package_item_ids };
}

interface BlankAppendixEResult {
  buffer: Buffer;
  blankPath: string;
  answersPath: string;
  answerCount: number;
}

/**
 * WO-ingest step 8: Appendix E carries TSI's submitted answers. Using the shared
 * header-aware layout (text/xlsx.ts), clear the narrative answer column and the
 * yes/no column on every question row, record the originals keyed `sheet!cell`,
 * and write the blanked workbook to the fixed demo paths. Headers, ids, questions,
 * business-benefit text and the cover tab stay untouched.
 */
async function blankAppendixE(dir: string, filename: string): Promise<BlankAppendixEResult> {
  const srcPath = path.join(dir, filename);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(srcPath);

  const answers: Record<string, string> = {};
  workbook.eachSheet((sheet) => {
    const layout = sheetLayout(sheet);
    if (!layout || !layout.answer_column) return;
    const cols = [layout.answer_column, ...(layout.yes_no_column ? [layout.yes_no_column] : [])];
    for (const rowNumber of layout.question_rows) {
      for (const col of cols) {
        const cell = sheet.getRow(rowNumber).getCell(col);
        const text = cellText(cell);
        if (!text.trim()) continue;
        answers[`${sheet.name}!${cell.address}`] = text;
        cell.value = null;
      }
    }
  });
  if (Object.keys(answers).length === 0) throw new Error("blankAppendixE: no answer cells found; layout detection failed");

  const demoDir = path.join("data", "demo");
  fs.mkdirSync(demoDir, { recursive: true });
  const blankPath = path.join(demoDir, "appendix-e-blank.xlsx");
  const answersPath = path.join(demoDir, "appendix-e-answers.json");
  await workbook.xlsx.writeFile(blankPath);
  fs.writeFileSync(answersPath, JSON.stringify(answers, null, 2));

  return { buffer: fs.readFileSync(blankPath), blankPath, answersPath, answerCount: Object.keys(answers).length };
}
