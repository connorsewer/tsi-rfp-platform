import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { ExtractedChunk } from "./types";

/** Cap big PDFs (the 22 MB Denver response) at 600 pages. */
const MAX_PDF_PAGES = 600;
/** Uploads stop at 50 MB a batch; library documents come off a disk, so their ceiling is higher. */
export const MAX_PDF_BYTES = 100 * 1024 * 1024;
/** A dense page is under 10,000 characters. More than this on one page is a damaged or planted file. */
const MAX_PDF_PAGE_CHARS = 100_000;
/** About 2,000 dense pages of text; reading stops there and the file is marked capped. */
const MAX_PDF_TOTAL_CHARS = 20_000_000;
/**
 * How much the process may grow while one PDF is read. A real 600-page package stays well
 * under it; a file whose streams unpack to gigabytes (1.4 GB in the adversarial review) hits it.
 */
const PDF_MEMORY_LIMIT_MB = 512;
const PDF_TIME_LIMIT_MS = 3 * 60 * 1000;

export interface PdfExtractionResult {
  /** `glyphs`: D-311, the key of each U+FFFD in the page's text, in order, when its glyphs could be matched (`pdf-lost-glyphs.mjs`). */
  chunks: Array<ExtractedChunk & { glyphs?: string[] }>;
  page_count: number;
  capped: boolean;
}

/** The thread's source ships beside this file (the Dockerfile copies src/); the Next build doesn't bundle it. */
const WORKER = path.join(process.cwd(), "src/lib/ingest/text/pdf-worker.mjs");

const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));

/**
 * Page-by-page text via pdfjs-dist, one chunk per page. The reading runs in a worker thread that
 * is ended when the process grows past `memoryLimitMb` or the read passes `timeoutMs`, so a
 * decompression bomb is refused in words instead of exhausting the server.
 */
export async function extractPdfText(filePath: string, opts: PdfWorkerLimits = {}): Promise<PdfExtractionResult> {
  const m = await runPdfWorker<PdfExtractionResult>(WORKER, filePath, opts);
  return { chunks: m.chunks, page_count: m.page_count, capped: m.capped };
}

export interface PdfWorkerLimits {
  memoryLimitMb?: number;
  timeoutMs?: number;
}

/**
 * Runs a PDF-reading script (`worker`, a plain .mjs beside this file's) on `filePath` in a worker
 * thread under this file's limits: size, pages, characters, memory and time. The script posts one
 * message, `{ ok: true, ...result }` or `{ ok: false, message }`. The passage reader uses it too.
 */
export async function runPdfWorker<T>(worker: string, filePath: string, opts: PdfWorkerLimits = {}): Promise<T> {
  const size = fs.statSync(filePath).size;
  if (size > MAX_PDF_BYTES) throw new Error(`This PDF is ${mb(size)} MB. The app reads PDFs up to ${mb(MAX_PDF_BYTES)} MB; split it and add the parts.`);
  const limitMb = opts.memoryLimitMb ?? PDF_MEMORY_LIMIT_MB;
  const timeoutMs = opts.timeoutMs ?? PDF_TIME_LIMIT_MS;

  return new Promise<T>((resolve, reject) => {
    const baseline = process.memoryUsage.rss();
    // The thread imports the file as is from src/. Handed a path, the Next build bundles it, and
    // bundled pdfjs-dist can't find the files it loads at run time.
    const thread = new Worker(`import(${JSON.stringify(pathToFileURL(worker).href)})`, {
      eval: true,
      workerData: { filePath, maxPages: MAX_PDF_PAGES, maxPageChars: MAX_PDF_PAGE_CHARS, maxTotalChars: MAX_PDF_TOTAL_CHARS },
      // The heap ceiling catches runaway objects; the watch below catches unpacked buffers, which live outside it.
      resourceLimits: { maxOldGenerationSizeMb: limitMb, maxYoungGenerationSizeMb: 64 },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      clearTimeout(timer);
      fn();
    };
    const refuse = (message: string) => finish(() => void thread.terminate().finally(() => reject(new Error(message))));
    const tooBig = "This PDF unpacks to more than the app can read safely, so it was not read. It may be damaged. Save it again as a new PDF (Print to PDF works) and add that copy.";

    const watch = setInterval(() => {
      if (process.memoryUsage.rss() - baseline > limitMb * 1024 * 1024) refuse(tooBig);
    }, 20);
    const timer = setTimeout(() => refuse(`This PDF took more than ${Math.round(timeoutMs / 60_000) || 1} minutes to read, so it was not read. Split it and add the parts.`), timeoutMs);

    thread.on("message", (m: ({ ok: true } & T) | { ok: false; message: string }) =>
      finish(() => {
        void thread.terminate();
        if (m.ok) resolve(m);
        else reject(new Error(m.message));
      }),
    );
    thread.on("error", (err: Error & { code?: string }) => finish(() => reject(err.code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error(tooBig) : err)));
    thread.on("exit", (code) => finish(() => reject(new Error(`The PDF reader stopped (exit ${code}) before it finished.`))));
  });
}
