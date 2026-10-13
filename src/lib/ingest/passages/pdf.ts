import path from "node:path";
import { runPdfWorker, type PdfWorkerLimits } from "../text/pdf";
import { misplacedRuns, passagesFromPdfRuns, type PdfPageRuns } from "./pdf-layout";
import { countChars, type LayoutReader, type PassageRead } from "./types";

/** The thread's source ships beside this file (the Dockerfile copies src/), like the page-text reader's. */
const WORKER = path.join(process.cwd(), "src/lib/ingest/passages/pdf-runs-worker.mjs");

/** Bump when the cutting rules change, so a read says which rules made its passages. */
export const PDF_LAYOUT_READER = "pdfjs-layout@1";

/** Every PDF passage from the runs pdf.js reports, cut by position and font (`pdf-layout.ts`). */
export function pdfReader(limits: PdfWorkerLimits = {}): LayoutReader {
  return {
    name: PDF_LAYOUT_READER,
    async read(filePath: string): Promise<PassageRead> {
      const m = await runPdfWorker<{ pages: PdfPageRuns[]; page_count: number; capped: boolean }>(WORKER, filePath, limits);
      const passages = passagesFromPdfRuns(m.pages);
      const bad = misplacedRuns(m.pages, passages);
      if (bad) throw new Error(`The passage reader placed ${bad} pieces of this PDF's text in no passage or in two, so its passages weren't kept.`);
      return {
        reader: PDF_LAYOUT_READER,
        passages,
        source_chars: m.pages.reduce((n, p) => n + p.runs.reduce((k, r) => k + countChars(r.str), 0), 0),
        page_count: m.page_count,
        pages_read: m.pages.length,
        pages_without_text: m.pages.filter((p) => !p.runs.some((r) => r.str.trim())).length,
        capped: m.capped,
      };
    },
  };
}
