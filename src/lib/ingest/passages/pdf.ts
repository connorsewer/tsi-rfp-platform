import path from "node:path";
import { fillFile, hasLost } from "@/lib/text/lost-letters";
import { runPdfWorker, type PdfWorkerLimits } from "../text/pdf";
import { markCachePath, OCR_ENGINE, ocrPdfPages, readOcrCache, writeOcrCache, type NotReadWhy, type OcrPage } from "./ocr";
import { inOutline, markerPictures, markerRuns } from "./marker-pictures";
import { misplacedRuns, passagesFromPdfRuns, type PdfPageRuns } from "./pdf-layout";
import { classifyPage, NEEDS_SCAN_READ, type PageKind } from "./scan-detect";
import { markScanPassages, ocrRuns, unreadable, withoutRuns, type ScanRuns } from "./scan-read";
import { countChars, emptyScans, type LayoutReader, type PassageRead, type ScanNotRead, type ScanReport } from "./types";

/** The thread's source ships beside this file (the Dockerfile copies src/), like the page-text reader's. */
const WORKER = path.join(process.cwd(), "src/lib/ingest/passages/pdf-runs-worker.mjs");

/**
 * Bump when the cutting rules change, so a read says which rules made its passages. Ids still hash "pdfjs-layout@1" (`idReaderOf`).
 * @3: a passage whose first line is a short title says so (`style.title_line`). @4 (D-651): tables with drawn borders are read cell by cell.
 */
export const PDF_LAYOUT_READER = "pdfjs-layout@4";

/** Scanned pages are read only when `SCAN_READ=on`; with it off, a PDF is read for its text layer alone. */
export const scanReadOn = (): boolean => process.env.SCAN_READ === "on";

export interface PdfReaderOptions {
  limits?: PdfWorkerLimits;
  /** Look for scanned pages (default: when `SCAN_READ=on`). */
  scans?: boolean;
  /**
   * What to do about the pictures of scanned pages. "run": read them with the engine now (the job).
   * "cached": use what the engine found before, if the cache has it; the rest is recorded as pending.
   * Off: all of it is pending.
   */
  ocr?: "run" | "cached" | false;
  /** Where this file's engine results are kept (`ocrCachePath`). */
  ocrCache?: string;
  ocrLimits?: Parameters<typeof ocrPdfPages>[2];
}

interface ScanOutcome {
  report: ScanReport;
  /** Pages with their scanned words added (or a gibberish layer taken out). */
  pages: PdfPageRuns[];
  picture: Map<number, ScanRuns>;
  /** Whether the engine's name belongs on the read. */
  engine: boolean;
}

/** Finds the file's scanned pages and reads what the options allow of them. */
async function readScans(filePath: string, all: PdfPageRuns[], opts: PdfReaderOptions): Promise<ScanOutcome> {
  const kinds = new Map<number, PageKind>(all.map((p) => [p.page, classifyPage(p.signals, p.runs)]));
  const need = all.filter((p) => NEEDS_SCAN_READ.includes(kinds.get(p.page)!)).map((p) => p.page);
  const report = emptyScans();
  report.layer = all.filter((p) => kinds.get(p.page) === "layer_scan").map((p) => p.page);
  // A text layer that isn't words is never kept: the picture replaces it, or the page waits for it.
  let pages = all.map((p) => (kinds.get(p.page) === "gibberish" ? withoutRuns(p) : p));
  const picture = new Map<number, ScanRuns>();
  // Scanned pages are read whole below; their numbers come with their words.
  const marked = await readMarks(filePath, pages, need, opts, report);
  pages = marked.pages;
  if (!need.length) return { report, pages, picture, engine: marked.engine };

  const ocr = opts.ocr || false;
  const cached = opts.ocrCache && ocr ? readOcrCache(opts.ocrCache, filePath) : new Map<number, OcrPage>();
  const missing = need.filter((p) => !cached.has(p));
  let found: OcrPage[] = need.filter((p) => cached.has(p)).map((p) => cached.get(p)!);
  let failed: Array<{ page: number; why: NotReadWhy }> = [];
  if (ocr === "run" && missing.length) {
    const result = await ocrPdfPages(filePath, missing, opts.ocrLimits);
    found = [...found, ...result.pages];
    failed = result.not_read;
    if (opts.ocrCache && result.pages.length) writeOcrCache(opts.ocrCache, filePath, result.pages);
  } else report.pending = missing;
  if (!found.length && !failed.length) return { report, pages, picture, engine: marked.engine };

  const notRead: Array<{ page: number; why: ScanNotRead }> = [...failed];
  const sure: number[] = [];
  for (const op of found) {
    const scan = ocrRuns(op);
    const why = unreadable(op, scan.runs);
    if (why) {
      notRead.push({ page: op.page, why });
      continue;
    }
    picture.set(op.page, scan);
    sure.push(op.confidence);
    report.picture.push(op.page);
    pages = pages.map((p) => (p.page === op.page ? { ...p, runs: [...p.runs, ...scan.runs] } : p));
  }
  report.not_read = notRead.sort((a, b) => a.page - b.page);
  report.picture.sort((a, b) => a - b);
  report.confidence = sure.length ? Math.round(sure.reduce((n, c) => n + c, 0) / sure.length) : null;
  report.engine = OCR_ENGINE;
  // A page the picture replaced is no longer a "layer" page.
  report.layer = report.layer.filter((p) => !picture.has(p));
  return { report, pages, picture, engine: true };
}

/**
 * D-351: list numbers a text page draws as small pictures, read by the engine box by box and put in as runs of
 * the lines they number. The same options as scanned pages: "run" reads them now (the job), "cached" uses what
 * was read before, and the rest wait (`marks_pending`), so the file's read is not complete until they are read.
 */
async function readMarks(filePath: string, pages: PdfPageRuns[], scanned: readonly number[], opts: PdfReaderOptions, report: ScanReport): Promise<{ pages: PdfPageRuns[]; engine: boolean }> {
  const marks = new Map(pages.filter((p) => !scanned.includes(p.page)).map((p) => [p.page, markerPictures(p)] as const).filter(([, m]) => m.length));
  if (!marks.size) return { pages, engine: false };
  const ocr = opts.ocr || false;
  const cache = opts.ocrCache ? markCachePath(opts.ocrCache) : null;
  const cached = cache && ocr ? readOcrCache(cache, filePath) : new Map<number, OcrPage>();
  const missing = [...marks.keys()].filter((p) => !cached.has(p));
  if (ocr === "run" && missing.length) {
    const result = await ocrPdfPages(filePath, missing, { ...opts.ocrLimits, regions: Object.fromEntries(missing.map((p) => [p, marks.get(p)!.map((m) => m.box)])) });
    for (const p of result.pages) cached.set(p.page, p);
    if (cache && result.pages.length) writeOcrCache(cache, filePath, result.pages);
    // A page the engine could not read keeps no numbers; it is not asked again on every read.
    if (cache) writeOcrCache(cache, filePath, result.not_read.map((n) => ({ page: n.page, words: [], confidence: 0 })));
  }
  report.marks = [...marks.keys()].filter((p) => cached.has(p));
  report.marks_pending = [...marks.keys()].filter((p) => !cached.has(p));
  // In reading order (page, then top to bottom), so each dotted number is checked against the one before it.
  const read = inOutline([...marks].flatMap(([page, m]) => markerRuns(m, cached.get(page)).map((r) => ({ ...r, page }))).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x));
  const out = pages.map((p) => {
    const runs = read.filter((r) => r.page === p.page).map(({ page: _, ...r }) => r);
    return runs.length ? { ...p, runs: [...p.runs, ...runs] } : p;
  });
  report.marks_read = read.length;
  return { pages: out, engine: read.length > 0 };
}

/**
 * D-310: a ligature drawn with no Unicode comes over as U+FFFD; the file's words fill each gap that makes one sure word.
 * D-311: each gap's glyph (the worker's `glyphs`) fills every gap that glyph drew once the file's words say what it is.
 */
export function withLettersFilled<T extends { pages: PdfPageRuns[] }>(m: T): T {
  if (!m.pages.some((p) => p.runs.some((r) => hasLost(r.str)))) return m;
  // Each run is read after the one before it, so a gap at a run's start opens a sentence only after a full stop.
  const runs = m.pages.flatMap((p) => p.runs);
  const lead = new Map<PdfPageRuns["runs"][number], string>();
  let before = "";
  for (const r of runs) {
    lead.set(r, !before || /[.!?]\s*$/.test(before) ? "" : "a ");
    if (r.str.trim()) before = r.str;
  }
  const filled = fillFile(runs.map((r) => ({ text: lead.get(r)! + r.str, glyphs: r.glyphs })));
  const to = new Map(runs.map((r, k) => [r, filled[k].slice(lead.get(r)!.length)] as const));
  const fill = (r: PdfPageRuns["runs"][number]) => {
    if (!r.glyphs && to.get(r) === r.str) return r;
    const { glyphs: _, ...rest } = r;
    return { ...rest, str: to.get(r)! };
  };
  return { ...m, pages: m.pages.map((p) => ({ ...p, runs: p.runs.map(fill) })) };
}

/** Every PDF passage from the runs pdf.js reports, cut by position and font (`pdf-layout.ts`). */
export function pdfReader(opts: PdfReaderOptions = {}): LayoutReader {
  const scans = opts.scans ?? scanReadOn();
  return {
    name: PDF_LAYOUT_READER,
    async read(filePath: string): Promise<PassageRead> {
      const m = withLettersFilled(await runPdfWorker<{ pages: PdfPageRuns[]; page_count: number; capped: boolean }>(WORKER, filePath, opts.limits));
      const scanned = scans ? await readScans(filePath, m.pages, opts) : undefined;
      const pages = scanned?.pages ?? m.pages;
      const passages = passagesFromPdfRuns(pages);
      const bad = misplacedRuns(pages, passages);
      if (bad) throw new Error(`The passage reader placed ${bad} pieces of this PDF's text in no passage or in two, so its passages were not kept.`);
      if (scanned) markScanPassages(passages, scanned.picture, new Set(scanned.report.layer));
      return {
        reader: scanned?.engine ? `${PDF_LAYOUT_READER}+${OCR_ENGINE}` : PDF_LAYOUT_READER,
        passages,
        source_chars: pages.reduce((n, p) => n + p.runs.reduce((k, r) => k + countChars(r.str), 0), 0),
        page_count: m.page_count,
        pages_read: m.pages.length,
        pages_without_text: pages.filter((p) => !p.runs.some((r) => r.str.trim())).length,
        capped: m.capped,
        ...(scanned ? { scans: scanned.report } : {}),
      };
    },
  };
}
