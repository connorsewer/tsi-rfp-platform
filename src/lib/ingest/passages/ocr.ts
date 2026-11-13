import fs from "node:fs";
import path from "node:path";
import { runGuardedChild, type ChildWords } from "@/lib/proc/guarded-child";

/**
 * Reads the words off scanned pages. The engine runs in a child process, not in
 * this one, so the guard below can end it cleanly: on a page that takes too long, on memory over
 * the limit, on the file's whole time. Whatever pages were done by then are kept, the rest named
 * "not read" with the reason. Nothing is kept warm: the child ends after every file.
 */

/** One word the engine found, in PDF user space (origin bottom left, as the text reader's runs are). */
export interface OcrWord {
  text: string;
  /** The engine's own sureness of this word, 0 to 100. */
  conf: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Words of one printed line share a number. */
  line: number;
  /** The line's baseline (user-space y) and its size in user units, from the engine's row height: one for every word of the line. */
  line_base: number;
  line_size: number;
}

export interface OcrPage {
  page: number;
  words: OcrWord[];
  /** The engine's sureness of the page, 0 to 100. */
  confidence: number;
}

export type NotReadWhy = "page_limit" | "timeout" | "memory" | "error";

export interface OcrResult {
  pages: OcrPage[];
  not_read: Array<{ page: number; why: NotReadWhy }>;
  /** What stopped the run early, in words, or null. */
  message: string | null;
}

export interface OcrLimits {
  /** Pages one file may have read; the rest are named. */
  maxPages: number;
  /** One page's time. */
  pageTimeoutMs: number;
  /** The whole file's time. */
  fileTimeoutMs: number;
  /** The child's memory, in MB, over which it is ended. */
  memoryLimitMb: number;
  dpi: number;
  maxSide: number;
  maxPixels: number;
}

export const OCR_LIMITS: OcrLimits = {
  maxPages: 200,
  pageTimeoutMs: 60_000,
  fileTimeoutMs: 25 * 60_000,
  memoryLimitMb: 1536,
  dpi: 200,
  maxSide: 2400,
  maxPixels: 2400 * 3300,
};

/** The engine's version, recorded on every read it makes. */
export const OCR_ENGINE = "tesseract-7.0.0-eng-best";

/** The child's source ships beside this file (the Dockerfile copies src/); the Next build doesn't bundle it. */
const CHILD = path.join(process.cwd(), "src/lib/ingest/passages/ocr-child.mjs");

/** What a person reads when the reading is stopped. */
const OCR_WORDS: ChildWords = {
  pageTimeout: "A scanned page took more than a minute to read, so reading stopped there.",
  totalTimeout: "Reading the scanned pages took too long, so it stopped.",
  memory: "Reading the scanned pages needed more memory than the app allows, so it stopped.",
  failed: (detail) => (detail ? `The scanned pages could not be read: ${detail}` : "The scanned pages could not be read."),
  stoppedEarly: "The scanned-page reader stopped before it finished.",
};

/** Reads `pages` (numbers from 1) of the PDF at `filePath`. Never throws for the file: what couldn't be read comes back named. */
export async function ocrPdfPages(
  filePath: string,
  pages: number[],
  opts: Partial<OcrLimits> & {
    /** The child's environment, for a test that takes the network away. */
    env?: NodeJS.ProcessEnv;
    /** D-351: read only these boxes of each page (user space), each as one word, not the whole page. */
    regions?: Record<number, Array<[number, number, number, number]>>;
  } = {},
): Promise<OcrResult> {
  const { env, regions, ...given } = opts;
  const limits = { ...OCR_LIMITS, ...given };
  const wanted = pages.slice(0, limits.maxPages);
  const over = pages.slice(limits.maxPages).map((page) => ({ page, why: "page_limit" as const }));
  const overMessage = over.length ? `Only the first ${limits.maxPages} scanned pages are read.` : null;
  if (!wanted.length) return { pages: [], not_read: over, message: overMessage };

  const done: OcrPage[] = [];
  const run = await runGuardedChild<{ type: "page"; page: number; words?: OcrWord[]; confidence?: number }>(
    CHILD,
    { filePath, pages: wanted, dpi: limits.dpi, maxSide: limits.maxSide, maxPixels: limits.maxPixels, ...(regions ? { regions } : {}) },
    { pageTimeoutMs: limits.pageTimeoutMs, totalTimeoutMs: limits.fileTimeoutMs, memoryLimitMb: limits.memoryLimitMb },
    OCR_WORDS,
    (m) => done.push({ page: m.page, words: m.words ?? [], confidence: m.confidence ?? 0 }),
    env ? { env } : {},
  );
  const read = new Set(done.map((p) => p.page));
  const left = wanted.filter((p) => !read.has(p)).map((page) => ({ page, why: (run.stop?.why ?? "error") as NotReadWhy }));
  return { pages: done, not_read: [...left, ...over], message: run.stop?.message ?? overMessage };
}

/**
 * What the engine found is kept beside the database (`data/ocr/<rfp>/<file>.json`), so reading the file
 * again re-cuts its passages from the same words without running the engine for minutes. It is only a
 * cache: lose it and the next read runs the engine again. The RFP's deletion and the backup take it with `data/`.
 */
/** D-351: the numbers read from a file's small pictures, kept apart from its scanned pages' words. */
export const markCachePath = (cache: string) => cache.replace(/\.json$/, ".marks.json");

export const ocrCachePath = (rfp_id: string, package_item_id: string, dataDir = path.join(process.cwd(), "data")) =>
  // OCR_CACHE_DIR is for tests, so they never write into the repo's own data/.
  path.join(process.env.OCR_CACHE_DIR || path.join(dataDir, "ocr"), rfp_id, `${package_item_id}.json`);

interface CacheFile {
  engine: string;
  /** The file's size: a different file under the same name is never read from this. */
  size: number;
  pages: OcrPage[];
}

/** The pages already read for this file by this engine. */
export function readOcrCache(cache: string, filePath: string): Map<number, OcrPage> {
  try {
    const c = JSON.parse(fs.readFileSync(cache, "utf8")) as CacheFile;
    if (c.engine !== OCR_ENGINE || c.size !== fs.statSync(filePath).size) return new Map();
    return new Map(c.pages.map((p) => [p.page, p]));
  } catch {
    return new Map();
  }
}

/** Adds pages to the file's cache, whole or not at all (written aside, then moved over). */
export function writeOcrCache(cache: string, filePath: string, pages: OcrPage[]): void {
  const have = readOcrCache(cache, filePath);
  for (const p of pages) have.set(p.page, p);
  const body: CacheFile = { engine: OCR_ENGINE, size: fs.statSync(filePath).size, pages: [...have.values()].sort((a, b) => a.page - b.page) };
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  const tmp = `${cache}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(body));
  fs.renameSync(tmp, cache);
}
