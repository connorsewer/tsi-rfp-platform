import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_chunks, jobs, package_items } from "@/lib/domain/schema";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { count } from "@/lib/format/count";
import { type OcrPage, ocrCachePath, readOcrCache } from "./ocr";
import { scanReadOn } from "./pdf";
import { readPassages, type FileCoverage } from "./store";

/**
 * Parsing step 4: a file's scanned pages are read in the background, never inside Add files (a page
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

/** Queues the read of a file's pending scanned pages. Nothing when there are none, the feature is off, or one is already queued. */
export function queueScanRead(db: Db, coverage: FileCoverage, ctx: { rfp_id: string; package_item_id: string; correlation_id: string }) {
  const n = coverage.scans.pending.length;
  if (!scanReadOn() || !n || live(db, ctx.package_item_id)) return null;
  return enqueue(db, { kind: OCR_KIND, rfp_id: ctx.rfp_id, correlation_id: ctx.correlation_id, progress_message: `Reading ${count(n, "scanned page")}`, payload: { package_item_id: ctx.package_item_id } });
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
  const parts = [`Read ${count(s.picture.length, "scanned page")}${s.confidence != null ? ` (about ${s.confidence}% sure)` : ""}`];
  if (s.not_read.length) parts.push(`${count(s.not_read.length, "page")} couldn't be read`);
  return `${parts.join("; ")}.`;
}

defineJobKind(OCR_KIND, {
  limit: 2,
  run: async ({ db, job }) => {
    const package_item_id = (job.payload as { package_item_id?: string }).package_item_id;
    if (!package_item_id) throw new Error("The scanned-page job has no file.");
    const cov = await readPassages(db, package_item_id, { ocr: "run" });
    if (cov.status !== "read") throw new Error(cov.message ?? "The file couldn't be read.");
    writeScanChunks(db, package_item_id, cov.scans.picture);
    const message = readLine(cov);
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: { message, scans: cov.scans }, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
  // A restart cut the run short: start it again. A page the engine itself couldn't read is named, never repeated.
  again: (_db, job) => job.payload,
});
