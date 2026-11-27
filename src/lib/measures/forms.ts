import { eq } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import { MAX_PDF_BYTES } from "@/lib/ingest/text/pdf";

/**
 * D-450 PR 1b (asked by D-453). The buyer's files by kind: a PDF with fields a person can type in, a flat PDF,
 * a Word file, a spreadsheet. Tells how much of the form filling a later phase could do in the buyer's own
 * file. Read only: it opens each stored file to look, and writes nothing.
 */

export type FileKind = "fillable_pdf" | "flat_pdf" | "unreadable_pdf" | "word" | "spreadsheet" | "other" | "missing";

/** Document types a person gives the buyer's forms. */
const FORM_TYPES = new Set(["questionnaire", "pricing_form", "submission_form", "attachment"]);
/** TSI's own past answers are never the buyer's files. */
const NOT_BUYER = new Set(["tsi_prior_response", "past_bid"]);

export function kindByName(name: string, mime: string | null): "pdf" | "word" | "spreadsheet" | "other" {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".pdf" || mime === "application/pdf") return "pdf";
  if ([".docx", ".doc", ".rtf"].includes(ext) || mime?.includes("wordprocessingml") || mime === "application/msword") return "word";
  if ([".xlsx", ".xls", ".xlsm", ".csv"].includes(ext) || mime?.includes("spreadsheetml") || mime === "application/vnd.ms-excel") return "spreadsheet";
  return "other";
}

/** The form fields (widgets a person can fill) on a PDF's pages, or null when it cannot be read. */
export async function pdfFieldCount(bytes: Uint8Array): Promise<number | null> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, isEvalSupported: false, verbosity: 0 } as unknown as Parameters<typeof getDocument>[0]);
  try {
    const doc = await task.promise;
    let fields = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const annotations: Array<{ subtype?: string; fieldType?: string }> = await (await doc.getPage(n)).getAnnotations();
      fields += annotations.filter((a) => a.subtype === "Widget" && a.fieldType).length;
    }
    return fields;
  } catch {
    return null;
  } finally {
    await task.destroy();
  }
}

export interface BuyerFile {
  name: string;
  document_type: string;
  /** A form the buyer gave to fill in, by the document type a person set. */
  form: boolean;
  kind: FileKind;
  /** Form fields on a fillable PDF; null on every other kind. */
  fields: number | null;
}

/** The buyer's current files on one RFP: not replaced by a later version, not a reference copy, not TSI's own. */
export async function buyerFiles(db: Db, rfp_id: string): Promise<BuyerFile[]> {
  const items = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const replaced = new Set(items.map((i) => i.supersedes_package_item_id).filter((x): x is string => !!x));
  const out: BuyerFile[] = [];
  for (const i of items) {
    if (replaced.has(i.package_item_id) || i.version_status === "reference" || i.version_status === "superseded" || NOT_BUYER.has(i.document_type)) continue;
    const name = path.basename(i.original_filename ?? i.normalized_display_name);
    const base = { name, document_type: i.document_type, form: FORM_TYPES.has(i.document_type) };
    const kind = kindByName(name, i.mime_type);
    const file = path.resolve(i.storage_reference);
    if (!fs.existsSync(file)) out.push({ ...base, kind: "missing", fields: null });
    else if (kind !== "pdf") out.push({ ...base, kind, fields: null });
    else {
      // A PDF too big for ingest is too big to open here; the live container has little memory to spare.
      const fields = fs.statSync(file).size > MAX_PDF_BYTES ? null : await pdfFieldCount(new Uint8Array(fs.readFileSync(file)));
      out.push({ ...base, kind: fields === null ? "unreadable_pdf" : fields > 0 ? "fillable_pdf" : "flat_pdf", fields: fields ? fields : null });
    }
  }
  return out;
}
