import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_chunks, package_items } from "@/lib/domain/schema";
import * as E from "@/lib/domain/enums";
import { extractPdfText } from "./text/pdf";
import { extractDocxText } from "./text/docx";
import { extractXlsxText } from "./text/xlsx";
import { extractPlainText } from "./text/plain";
import type { ExtractedChunk } from "./text/types";
import { recordEvent } from "@/lib/domain/events";
import { queueScanRead } from "./passages/ocr-job";
import { readPassages, type FileCoverage } from "./passages/store";
import { unligature } from "@/lib/text/ligature-fix";
import { applyFills, planFills } from "@/lib/text/lost-letters";

export interface ExtractTextResult {
  chunk_count: number;
  method?: string;
  page_count?: number;
  capped?: boolean;
  /** Parsing step 1: the file cut into passages, and whether they hold every character read. */
  passages: FileCoverage;
}

/**
 * Dispatches by mime type, writes `document_chunks`, sets
 * `text_extracted_at`, and appends `package_item.text_extracted`. Idempotent:
 * rerunning deletes and rewrites this item's chunks. Then cuts the file into passages
 * (`passages/store.ts`); that read never fails this one, and its outcome rides on the event.
 */
export async function extractText(
  db: Db,
  package_item_id: string,
  opts: { correlation_id: string; actor_type?: (typeof E.ACTOR_TYPE)[number] },
): Promise<ExtractTextResult> {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`extractText: no package_item ${package_item_id}`);

  let chunks: ExtractedChunk[];
  let page_count: number | undefined;
  let method: string | undefined;
  let capped: boolean | undefined;

  if (item.mime_type === "application/pdf") {
    const r = await extractPdfText(item.storage_reference);
    ({ page_count, capped } = r);
    // D-281: Calibri's "ti", "tf" and "tt" as lookalike letters, cleaned as the passages are (D-260).
    // D-310: the same ligatures lost to U+FFFD, filled from the file's own words as the passages are.
    const plan = planFills(r.chunks.map((c) => unligature(c.text)));
    chunks = r.chunks.map((c) => {
      const text = applyFills(unligature(c.text), plan).text;
      return text === c.text ? c : { ...c, text, char_count: text.length };
    });
  } else if (item.mime_type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || item.mime_type === "application/msword") {
    const r = await extractDocxText(item.storage_reference);
    chunks = r.chunks;
    method = r.method;
  } else if (item.mime_type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || item.mime_type === "application/vnd.ms-excel") {
    ({ chunks } = await extractXlsxText(item.storage_reference));
  } else if (item.mime_type === "text/plain") {
    ({ chunks } = await extractPlainText(item.storage_reference));
  } else {
    throw new Error(`extractText: unsupported mime type "${item.mime_type}" for ${item.original_filename ?? package_item_id}`);
  }

  // Idempotent rerun: drop this item's prior chunks before writing the new set.
  db.delete(document_chunks).where(eq(document_chunks.package_item_id, package_item_id)).run();
  if (chunks.length) {
    db.insert(document_chunks)
      .values(
        chunks.map((c) => ({
          package_item_id,
          rfp_id: item.rfp_id,
          ordinal: c.ordinal,
          locator_type: c.locator_type,
          locator_value: c.locator_value,
          text: c.text,
          char_count: c.char_count,
        })),
      )
      .run();
  }

  const passages = await readPassages(db, package_item_id);
  // Parsing step 4: a scan's pictures are read in the background (SCAN_READ=on), and its pages' words join the page text then.
  queueScanRead(db, passages, { rfp_id: item.rfp_id, package_item_id, correlation_id: opts.correlation_id });

  const text_extracted_at = new Date().toISOString();
  db.update(package_items)
    .set({ text_extracted_at, ...(page_count != null ? { page_count } : {}) })
    .where(eq(package_items.package_item_id, package_item_id))
    .run();

  recordEvent(db, {
    correlation_id: opts.correlation_id,
    rfp_id: item.rfp_id,
    event_type: "package_item.text_extracted",
    actor_type: opts.actor_type ?? "system",
    actor_id: "ingest.extractText",
    related_object_type: "package_item",
    related_object_id: package_item_id,
    metadata: {
      chunk_count: chunks.length,
      ...(method ? { method } : {}),
      ...(capped ? { capped: true } : {}),
      passages: { status: passages.status, count: passages.passage_count, complete: passages.complete, ...(passages.message ? { message: passages.message } : {}) },
    },
  });

  return { chunk_count: chunks.length, method, page_count, capped, passages };
}
