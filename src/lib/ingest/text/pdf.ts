import fs from "node:fs";
// Node build: no browser, no DOM. Verified against the installed v6.3.289 source
// (node_modules/pdfjs-dist/legacy/build/pdf.mjs) — in Node it detects `isNodeJS`
// and disables the worker automatically (runs the parser in-process), so no
// `GlobalWorkerOptions.workerSrc` setup is needed here.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ExtractedChunk } from "./types";

/** WO-ingest step 2: cap big PDFs (the 22 MB Denver response) at 600 pages. */
export const MAX_PDF_PAGES = 600;

export interface PdfExtractionResult {
  chunks: ExtractedChunk[];
  page_count: number;
  capped: boolean;
}

/**
 * Page-by-page text via pdfjs-dist. One chunk per page. `hasEOL` on each text
 * item marks a real line break in the PDF's content stream, which is enough
 * to keep table rows on their own line without reconstructing layout.
 */
export async function extractPdfText(filePath: string): Promise<PdfExtractionResult> {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const loadingTask = getDocument({ data });
  const doc = await loadingTask.promise;
  try {
    const page_count = doc.numPages;
    const capped = page_count > MAX_PDF_PAGES;
    const pagesToRead = Math.min(page_count, MAX_PDF_PAGES);
    const chunks: ExtractedChunk[] = [];
    for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        let text = "";
        for (const item of content.items) {
          if (!("str" in item)) continue; // TextMarkedContent has no `str`
          text += item.str;
          text += item.hasEOL ? "\n" : item.str && !item.str.endsWith(" ") ? " " : "";
        }
        text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
        chunks.push({
          ordinal: pageNumber - 1,
          locator_type: "page",
          locator_value: `page ${pageNumber}`,
          text,
          char_count: text.length,
        });
      } finally {
        page.cleanup();
      }
    }
    return { chunks, page_count, capped };
  } finally {
    await loadingTask.destroy();
  }
}
