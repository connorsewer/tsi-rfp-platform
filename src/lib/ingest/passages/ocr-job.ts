import { and, eq, inArray } from "drizzle-orm";
import { FILE_REMOVED, removedFile } from "@/lib/domain/package-files";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { document_chunks, jobs, package_items, requirements } from "@/lib/domain/schema";
import { defineJobKind, enqueue, enqueueOnce } from "@/lib/chain/queue";
import { RowsLeaseLost, stillHoldsRows } from "@/lib/chain/rows-lease";
import { count } from "@/lib/format/count";
import { type OcrPage, ocrCachePath, readOcrCache } from "./ocr";
import { scanReadOn } from "./pdf";
import { bandLine } from "./scan-bands";
import { readPassages, type FileCoverage } from "./store";

/**
 * A file's scanned pages are read in the background, never inside Add files (a page
 * takes seconds). The text read records them as pending and queues this; the job reads each picture,
 * cuts the passages again with the scanned pages in them, and writes the pages' words where Ask's
 * file read, Show text and search look (`document_chunks`). Two at a time at most (`limit`), so a
 * heavy file never holds up the rest of the queue.
 */
export const OCR_KIND = "ocr";

const live = (db: Db, package_item_id: string) =>
  db
    .select({ payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.kind, OCR_KIND), inArray(jobs.status, ["queued", "running"])))
    .all()
    .some((j) => (j.payload as { package_item_id?: string }).package_item_id === package_item_id);

/**
 * The sentence that says a file's scanned pages are still being read, or null when none are: for any
 * step that would read the RFP's requirements from the passages as they stand. With `file`, only that file's pages count.
 */
export function scanReadWaiting(db: Db, rfp_id: string, file?: string): string | null {
  const open = db
    .select({ payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.kind, OCR_KIND), eq(jobs.rfp_id, rfp_id), inArray(jobs.status, ["queued", "running"])))
    .all()
    .map((j) => (j.payload as { package_item_id?: string }).package_item_id)
    .filter((id): id is string => !!id && (!file || id === file));
  if (!open.length) return null;
  return `The scanned pages of ${[...new Set(open.map((id) => fileName(db, id)))].join(", ")} are still being read. Signet reads their requirements when they finish.`;
}

const fileName = (db: Db, id: string): string => {
  const f = db.select({ a: package_items.original_filename, b: package_items.normalized_display_name }).from(package_items).where(eq(package_items.package_item_id, id)).get();
  return f?.a ?? f?.b ?? "a file";
};

/** Queues the read of a file's pending scanned pages. Nothing when there are none, the feature is off, or one is already queued. */
export function queueScanRead(db: Db, coverage: FileCoverage, ctx: { rfp_id: string; package_item_id: string; correlation_id: string }) {
  const n = coverage.scans.pending.length;
  const marks = coverage.scans.marks_pending?.length ?? 0;
  if (!scanReadOn() || !(n || marks) || live(db, ctx.package_item_id)) return null;
  const progress_message = n ? `Reading ${count(n, "scanned page")}` : `Reading the numbers drawn as pictures on ${count(marks, "page")}`;
  return enqueue(db, { kind: OCR_KIND, rfp_id: ctx.rfp_id, correlation_id: ctx.correlation_id, progress_message, payload: { package_item_id: ctx.package_item_id } });
}

/** A page's words as the page text Ask and search read: one line to a printed line. */
export function pageText(page: OcrPage): string {
  const lines = new Map<number, string[]>();
  for (const w of page.words) lines.set(w.line, [...(lines.get(w.line) ?? []), w.text]);
  return [...lines.values()].map((l) => l.join(" ")).join("\n");
}

/** Writes the scanned pages' words into the file's page text, replacing what those pages had (nothing, or a layer that wasn't words). */
export function writeScanChunks(db: Db, package_item_id: string, pages: number[]): void {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) return;
  const cached = readOcrCache(ocrCachePath(item.rfp_id, package_item_id), item.storage_reference);
  for (const p of pages) {
    const page = cached.get(p);
    if (!page) continue;
    const text = pageText(page);
    db.update(document_chunks)
      .set({ text, char_count: text.length })
      .where(and(eq(document_chunks.package_item_id, package_item_id), eq(document_chunks.locator_value, `page ${p}`)))
      .run();
  }
}

/** The job's closing line: how many pages were read, how sure, and what wasn't read. */
export function readLine(cov: FileCoverage): string {
  const s = cov.scans;
  const parts = s.picture.length || !s.marks?.length ? [`Read ${count(s.picture.length, "scanned page")}${s.confidence != null ? ` (${bandLine(s.confidence)})` : ""}`] : [];
  // D-351: list numbers drawn as pictures on text pages.
  if (s.marks?.length) {
    const n = s.marks_read ?? 0;
    const line = n ? `read ${count(n, "list number")} that the file shows as ${n === 1 ? "a picture" : "pictures"}` : "could not read the list numbers that the file shows as pictures";
    parts.push(parts.length ? line : line[0].toUpperCase() + line.slice(1));
  }
  if (s.not_read.length) parts.push(`${count(s.not_read.length, "page")} could not be read`);
  return `${parts.join("; ")}.`;
}

/** What a read started anyway, or a scan that finishes while a read runs, says: the scanned pages' rows come after it. */
export const SCANS_AFTER = "Some scanned pages are still being read. Signet reads their requirements when they finish.";
const READ_WHEN_DONE = "Its requirements are read when the read under way finishes.";
const READ_NEXT = "Its requirements are read next.";

/**
 * D-545, D-604. The read of the requirements of files whose scanned pages are in. It is its own job, so the queue
 * runs it only while no other read of the RFP's rows runs. Each finished scanned-page job flags its file
 * (`read_pending`) and puts this in line once for the RFP; a read of the rows that finishes does too, for files that
 * waited on it. Nothing while a scanned-page job of the RFP is still live: the last one to finish puts it in line.
 */
export const SCAN_ROWS_KIND = "scan_rows";

/** Puts the read of the files that wait in line, once per RFP. Nothing when no file waits. */
export function readScansThatWaited(db: Db, rfp_id: string, correlation_id = `ocr-${rfp_id}`): void {
  if (!deferredFiles(db, rfp_id).length) return;
  enqueueOnce(db, { kind: SCAN_ROWS_KIND, rfp_id, correlation_id, progress_message: "Waiting to read the scanned pages' requirements" });
}

/** The files whose scanned pages are in and whose requirements wait to be read. */
const deferredFiles = (db: Db, rfp_id: string): Array<{ job_id: string; package_item_id: string; result: Record<string, unknown> }> =>
  db
    .select()
    .from(jobs)
    .where(and(eq(jobs.kind, OCR_KIND), eq(jobs.rfp_id, rfp_id), eq(jobs.status, "succeeded")))
    .all()
    .filter((j) => (j.result as { read_pending?: boolean } | null)?.read_pending)
    .map((j) => ({ job_id: j.job_id, package_item_id: (j.payload as { package_item_id: string }).package_item_id, result: j.result as Record<string, unknown> }));

/**
 * Reads the waiting files' requirements: the chain's first read of the RFP when it has no requirements yet (it takes
 * every file), else Read this file for each waiting file, one after the other, so the rows from the scanned pages
 * exist and cite the passages the engine made. Each file's scanned-page job says what came of it on its line.
 */
async function readScanRows(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<string> {
  if (scanReadWaiting(db, rfp_id)) return "The scanned pages' requirements are read after the RFP's other scanned pages finish.";
  const waiting = deferredFiles(db, rfp_id);
  const files = [...new Set(waiting.map((d) => d.package_item_id))];
  if (!files.length) return "No scanned pages wait for their requirements to be read.";
  // Each file's scanned-page job gets its own line, and its flag is cleared only once its file was read or refused.
  const settle = (lineOf: (file: string) => string | undefined) => {
    stillHoldsRows(db);
    for (const d of waiting) {
      const line = lineOf(d.package_item_id);
      if (line === undefined) continue;
      const message = `${typeof d.result.message === "string" ? d.result.message : ""} ${line}`.trim();
      db.update(jobs).set({ progress_message: message, result: { ...d.result, message, read_pending: false } }).where(eq(jobs.job_id, d.job_id)).run();
    }
  };
  const { continueChain, readLibraryAgainIfOnFile } = await import("@/lib/chain/steps");
  if (!db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get()) {
    // The chain's first read takes every file. One already in line or running reads them, and puts this in line again when it ends.
    if (!continueChain(db, gateway, rfp_id, "inventory")) return READ_WHEN_DONE;
    settle(() => "The RFP's requirements are being read.");
    return "The RFP's requirements are being read.";
  }
  const { readFilePlan, readOneFile } = await import("@/lib/extract/read-file");
  const lines = new Map<string, string>();
  // D-375: set before a requirements read starts, so a read that replaced rows and then stopped still reads the library again.
  // An addendum read adds no rows to the list, so the library read stands.
  let replaced = false;
  for (const file of files) {
    const plan = readFilePlan(db, rfp_id, file);
    if (plan.refusal) {
      lines.set(file, `Its requirements were not read from the scanned pages: ${plan.refusal}`);
      continue;
    }
    if (plan.kind !== "addendum") replaced = true;
    try {
      lines.set(file, await readOneFile(db, gateway, rfp_id, file, correlation_id, "chain.ocr"));
    } catch (err) {
      // Another read took the rows: this one writes nothing more, the library read included. The flags stay for it.
      if (err instanceof RowsLeaseLost) throw err;
      // One file's read that fails leaves the next files to read.
      lines.set(file, `Its requirements were not read from the scanned pages (${err instanceof Error ? err.message : String(err)}). Read this file again to do it.`);
    }
  }
  if (replaced) readLibraryAgainIfOnFile(db, gateway, rfp_id);
  settle((file) => lines.get(file));
  return [...lines.values()].join(" ");
}

defineJobKind(SCAN_ROWS_KIND, {
  rows: true,
  run: async ({ db, gateway, job }) => {
    const message = await readScanRows(db, gateway, job.rfp_id!, job.correlation_id);
    stillHoldsRows(db);
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: { message }, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
  // A restart cut the read short: read again while files still wait.
  again: (db, job) => (job.rfp_id && deferredFiles(db, job.rfp_id).length ? job.payload : null),
  // A restart can land between a flag and its read: every RFP with a file waiting gets its read in line.
  recover: (db) => {
    const rfps = db.select({ rfp_id: jobs.rfp_id, result: jobs.result }).from(jobs).where(and(eq(jobs.kind, OCR_KIND), eq(jobs.status, "succeeded"))).all();
    for (const rfp_id of new Set(rfps.filter((j) => j.rfp_id && (j.result as { read_pending?: boolean } | null)?.read_pending).map((j) => j.rfp_id!))) readScansThatWaited(db, rfp_id);
  },
});

defineJobKind(OCR_KIND, {
  limit: 2,
  run: async ({ db, job }) => {
    const package_item_id = (job.payload as { package_item_id?: string }).package_item_id;
    if (!package_item_id) throw new Error("The scanned-page job has no file.");
    // A file taken off the package (Undo of adding it) is not read.
    if (removedFile(db, package_item_id)) throw new Error(FILE_REMOVED);
    const cov = await readPassages(db, package_item_id, { ocr: "run" });
    if (cov.status !== "read") throw new Error(cov.message ?? "The file could not be read.");
    if (removedFile(db, package_item_id)) throw new Error(FILE_REMOVED);
    writeScanChunks(db, package_item_id, cov.scans.picture);
    const message = readLine(cov);
    // Settled first, flagged for its requirements' read: that read waits while any scanned-page job of the RFP is live, this one included.
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: `${message} ${READ_NEXT}`, result: { message, scans: cov.scans, ...(job.rfp_id ? { read_pending: true } : {}) }, finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
    if (job.rfp_id) readScansThatWaited(db, job.rfp_id, job.correlation_id);
  },
  // A restart cut the run short: start it again. A page the engine itself couldn't read is named, never repeated.
  again: (_db, job) => job.payload,
});
