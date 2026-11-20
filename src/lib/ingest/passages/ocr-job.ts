import { and, eq, inArray } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { document_chunks, jobs, package_items, requirements } from "@/lib/domain/schema";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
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

/** How long a scanned-page job's own read of the requirements counts as running at most. */
const READING_FOR_MS = 60 * 60 * 1000;
/** When this process started: a note from before it was left by a read a restart or deploy cut short, so it holds nothing. */
const SINCE = new Date().toISOString();

/**
 * The sentence that says the requirements of a file's scanned pages are being read now, or null. That read runs
 * inside the scanned-page job after the job is marked done (`readAfterScan`), so no live job shows it: the job
 * notes `reading_requirements` while it reads. A person's Read again waits for it, since two reads of one RFP's
 * rows at once replace the same rows twice (State of Minnesota, 4 Nov: "FOREIGN KEY constraint failed").
 */
export function scanRequirementsReading(db: Db, rfp_id: string): string | null {
  const since = Math.max(Date.now() - READING_FOR_MS, Date.parse(SINCE));
  const files = db
    .select({ payload: jobs.payload, result: jobs.result })
    .from(jobs)
    .where(and(eq(jobs.kind, OCR_KIND), eq(jobs.rfp_id, rfp_id), eq(jobs.status, "succeeded")))
    .all()
    .filter((j) => {
      const at = (j.result as { reading_requirements?: unknown } | null)?.reading_requirements;
      return typeof at === "string" && Date.parse(at) >= since;
    })
    .map((j) => (j.payload as { package_item_id?: string }).package_item_id)
    .filter((id): id is string => !!id);
  if (!files.length) return null;
  const names = [...new Set(files.map((id) => fileName(db, id)))];
  // Two names at most, so the message stays short on a phone.
  const named = names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${count(names.length - 2, "more file")}` : names.join(" and ");
  return `The requirements of the scanned pages of ${named} are being read now. Read again once that finishes.`;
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

/**
 * D-545. Run when a read of the requirements finishes: the scanned pages that finished while it ran waited for it
 * (`read_pending`), and are read now, the first file with every other that waited. Nothing while a scanned-page job
 * of the RFP is still live: the last one to finish reads them. Never throws.
 */
export async function readScansThatWaited(db: Db, gateway: AiGateway, rfp_id: string): Promise<void> {
  if (scanReadWaiting(db, rfp_id)) return;
  const first = deferredFiles(db, rfp_id)[0];
  if (!first) return;
  const job = db.select({ correlation_id: jobs.correlation_id }).from(jobs).where(eq(jobs.job_id, first.job_id)).get();
  // Its flag, and every other file's that waited, goes once it is read (`settle`); a read still under way keeps them.
  await readAfterScan(db, gateway, rfp_id, first.package_item_id, job?.correlation_id ?? `ocr-${rfp_id}`);
}

/** The files whose scanned pages were read while another file's were still being read: their requirements wait for the last one. */
const deferredFiles = (db: Db, rfp_id: string): Array<{ job_id: string; package_item_id: string; result: Record<string, unknown> }> =>
  db
    .select()
    .from(jobs)
    .where(and(eq(jobs.kind, OCR_KIND), eq(jobs.rfp_id, rfp_id), eq(jobs.status, "succeeded")))
    .all()
    .filter((j) => (j.result as { read_pending?: boolean } | null)?.read_pending)
    .map((j) => ({ job_id: j.job_id, package_item_id: (j.payload as { package_item_id: string }).package_item_id, result: j.result as Record<string, unknown> }));

/**
 * What the scanned pages' words open, once they are in the file's passages: the chain's first read of the
 * RFP when no requirements exist yet (it waited for this), else the Read this file read of this file, so
 * the rows from the scanned pages exist and cite the passages the engine made. Never throws: the pages are read either way,
 * and a read that can't run now says why in the job's line (Read this file again does it).
 *
 * One read at a time: this runs inline, not through startStep, so nothing else keeps two of these off the same
 * RFP's rows. While another scanned-page job of the RFP is live this one only notes that its file is waiting
 * (`deferred`), and the last job to finish reads every file that waited, one after the other.
 */
export async function readAfterScan(db: Db, gateway: AiGateway, rfp_id: string, package_item_id: string, correlation_id: string, job_id?: string): Promise<{ line: string; deferred: boolean }> {
  // While this job reads the requirements, a person's Read again waits (`scanRequirementsReading`).
  const note = (reading: string | null) => {
    if (!job_id) return;
    const row = db.select({ result: jobs.result }).from(jobs).where(eq(jobs.job_id, job_id)).get();
    const { reading_requirements: _, ...rest } = (row?.result ?? {}) as Record<string, unknown>;
    db.update(jobs).set({ result: reading ? { ...rest, reading_requirements: reading } : rest }).where(eq(jobs.job_id, job_id)).run();
  };
  try {
    if (scanReadWaiting(db, rfp_id)) return { line: " Its requirements are read after the RFP's other scanned pages finish.", deferred: true };
    const { continueChain, latestStepJob, readLibraryAgainIfOnFile } = await import("@/lib/chain/steps");
    const { isJobLive } = await import("@/lib/extract/jobs");
    // Files whose read waited for this one, once each (a file can have had two scanned-page jobs). This file's own
    // earlier jobs are settled with them, since this read reads it.
    const waiting = deferredFiles(db, rfp_id);
    const waitingFiles = [...new Set(waiting.map((d) => d.package_item_id))].filter((id) => id !== package_item_id);
    const readLive = () => isJobLive(latestStepJob(db, rfp_id, "extraction")) || isJobLive(latestStepJob(db, rfp_id, "inventory")) || isJobLive(latestStepJob(db, rfp_id, "reread"));
    const settle = () => {
      for (const d of waiting) db.update(jobs).set({ result: { ...d.result, read_pending: false } }).where(eq(jobs.job_id, d.job_id)).run();
    };
    if (!db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get()) {
      // The chain's first read takes every file, those that waited included.
      const started = continueChain(db, gateway, rfp_id, "inventory");
      if (started) settle();
      // D-545: a first read already under way (one a person started anyway) reads these when it finishes.
      if (!started && readLive()) return { line: ` ${READ_WHEN_DONE}`, deferred: true };
      return { line: started ? " The RFP's requirements are being read." : "", deferred: false };
    }
    const { readFilePlan, readOneFile } = await import("@/lib/extract/read-file");
    // From the check to the note nothing awaits, so a person's Read again cannot start in between.
    // D-545: another read is under way, so these files wait for it and stay flagged; when it finishes it reads them
    // (`readScansThatWaited`), so a person never has to read them again by hand.
    if (readLive()) return { line: ` ${READ_WHEN_DONE}`, deferred: true };
    note(new Date().toISOString());
    const lines: string[] = [];
    // D-375: set before a requirements read starts, so a read that replaced rows and then stopped still reads the library again.
    // An addendum read adds no rows to the list, so the library read stands.
    let replaced = false;
    try {
      // This file, and any that waited for it.
      for (const file of [package_item_id, ...waitingFiles]) {
        const plan = readFilePlan(db, rfp_id, file);
        if (plan.refusal) lines.push(`Its requirements were not read from the scanned pages: ${plan.refusal}`);
        else {
          if (plan.kind !== "addendum") replaced = true;
          lines.push(await readOneFile(db, gateway, rfp_id, file, correlation_id, "chain.ocr"));
        }
      }
    } finally {
      if (replaced) readLibraryAgainIfOnFile(db, gateway, rfp_id);
    }
    settle();
    return { line: ` ${lines.join(" ")}`, deferred: false };
  } catch (err) {
    return { line: ` Its requirements were not read from the scanned pages (${err instanceof Error ? err.message : String(err)}). Read this file again to do it.`, deferred: false };
  } finally {
    note(null);
  }
}

defineJobKind(OCR_KIND, {
  limit: 2,
  run: async ({ db, gateway, job }) => {
    const package_item_id = (job.payload as { package_item_id?: string }).package_item_id;
    if (!package_item_id) throw new Error("The scanned-page job has no file.");
    const cov = await readPassages(db, package_item_id, { ocr: "run" });
    if (cov.status !== "read") throw new Error(cov.message ?? "The file could not be read.");
    writeScanChunks(db, package_item_id, cov.scans.picture);
    const message = readLine(cov);
    // Settled first: the reads below wait while any scanned-page job of the RFP is live, this one included.
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: { message, scans: cov.scans }, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
    if (job.rfp_id) {
      const then = await readAfterScan(db, gateway, job.rfp_id, package_item_id, job.correlation_id, job.job_id);
      if (then.line || then.deferred) db.update(jobs).set({ progress_message: `${message}${then.line}`, result: { message: `${message}${then.line}`, scans: cov.scans, ...(then.deferred ? { read_pending: true } : {}) } }).where(eq(jobs.job_id, job.job_id)).run();
    }
  },
  // A restart cut the run short: start it again. A page the engine itself couldn't read is named, never repeated.
  again: (_db, job) => job.payload,
});
