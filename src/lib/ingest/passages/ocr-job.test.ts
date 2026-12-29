import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { drain, startWorker } from "@/lib/chain/queue";
import { document_chunks, document_passages, jobs, package_items, requirements, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { extractText } from "../extract-text";
import { extractionRefusal } from "@/lib/extract/run";
import { rereadRefusal } from "@/lib/extract/reread";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { textOpenRows } from "@/lib/extract/text-check";
import { OCR_KIND, scanReadWaiting } from "./ocr-job";
import { idReaderOf, layoutReaderOf, passagesOf, readPassages } from "./store";
import { DOCX_READER } from "./office";
import { PDF_LAYOUT_READER } from "./pdf";
import { buildPdf, renderPdfPage, SCAN_PROFILE } from "./scan-fixtures";

// The engine's answer for the same bytes and pages is the same, so a file read again by a later test reuses the first run's words (scan.test.ts runs the real engine on every path).
vi.mock("./ocr", async (original) => {
  const real = await original<typeof import("./ocr")>();
  const memo = new Map<string, ReturnType<typeof real.ocrPdfPages>>();
  return {
    ...real,
    ocrPdfPages: (file: string, pages: number[], opts?: Parameters<typeof real.ocrPdfPages>[2]) => {
      const key = `${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")}:${pages.join(",")}`;
      if (!memo.has(key)) memo.set(key, real.ocrPdfPages(file, pages, opts));
      return memo.get(key)!;
    },
  };
});

/** A scanned PDF through Add files' own read: pending first, then the background job, then whole. */
const FAU = path.join(process.cwd(), "evals/passages/fau-itn-0008/FAU 2027-ITN-0008-AK.pdf");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-job-"));
let scan: string;

beforeAll(async () => {
  vi.stubEnv("OCR_CACHE_DIR", path.join(dir, "ocr"));
  const page = await renderPdfPage(FAU, 5, { degrade: SCAN_PROFILE });
  scan = path.join(dir, "scan.pdf");
  fs.writeFileSync(scan, buildPdf([{ image: page }, { image: page }]));
}, 60_000);
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Issuer" }).returning().get();
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "scan.pdf", normalized_display_name: "Scan", captured_by: "t.one", storage_reference: scan, mime_type: "application/pdf" })
    .returning()
    .get();
  return { db, rfp, item };
}
const jobsOf = (db: ReturnType<typeof setup>["db"]) => db.select().from(jobs).where(eq(jobs.kind, OCR_KIND)).all();

describe("scanned pages in Add files", () => {
  it("reads a PDF as before when the feature is off: no scan, no job, whole", async () => {
    vi.stubEnv("SCAN_READ", "");
    const { db, item } = setup();
    const r = await extractText(db, item.package_item_id, { correlation_id: "c0" });
    expect(r.passages).toMatchObject({ status: "read", pages_without_text: 2, complete: true });
    expect(r.passages.scans).toMatchObject({ pending: [], picture: [] });
    expect(jobsOf(db)).toEqual([]);
  });

  it("holds the file as not whole, queues the read, and finishes it in the background", async () => {
    vi.stubEnv("SCAN_READ", "on");
    const { db, item } = setup();
    startWorker(db, createExtractStubGateway(), { recover: false });
    const r = await extractText(db, item.package_item_id, { correlation_id: "c1" });
    expect(r.passages.scans.pending).toEqual([1, 2]);
    expect(r.passages.complete).toBe(false);
    const [job] = jobsOf(db);
    expect(job).toMatchObject({ kind: "ocr", progress_message: "Reading 2 scanned pages" });
    expect(job.payload).toEqual({ package_item_id: item.package_item_id });

    await drain(db);
    expect(jobsOf(db)[0]).toMatchObject({ status: "succeeded" });
    expect(String(jobsOf(db)[0].progress_message)).toMatch(/^Read 2 scanned pages \((read clearly|some doubt|doubtful) \(\d+%\)\)\./);

    const cov = await readPassages(db, item.package_item_id); // Read again: uses what the engine found, never starts it
    expect(cov).toMatchObject({ status: "read", complete: true });
    expect(cov.scans).toMatchObject({ picture: [1, 2], pending: [] });
    const passages = passagesOf(db, item.package_item_id);
    expect(passages.length).toBeGreaterThan(5);
    expect(passages.every((p) => (p.style as { ocr?: { source: string } }).ocr?.source === "picture")).toBe(true);
    // Ask's file read, Show text and search read the page text: the scanned pages' words are there.
    const chunks = db.select().from(document_chunks).where(eq(document_chunks.package_item_id, item.package_item_id)).all();
    expect(chunks.map((c) => c.char_count > 500)).toEqual([true, true]);
    expect(db.select().from(workflow_events).where(and(eq(workflow_events.event_type, "package_item.scan_read"), eq(workflow_events.related_object_id, item.package_item_id))).all().length).toBeGreaterThan(0);
  }, 180_000);

  it("never queues a second read of the same file while one waits", async () => {
    vi.stubEnv("SCAN_READ", "on");
    const { db, item } = setup();
    await extractText(db, item.package_item_id, { correlation_id: "a" });
    await extractText(db, item.package_item_id, { correlation_id: "b" });
    expect(jobsOf(db)).toHaveLength(1);
    await drain(db);
  }, 180_000);
});

describe("what the scanned pages' words open (parsing step 4)", () => {
  /** A file read once already (a row from its typed page), so the job's close reads the file again. */
  function readBefore(scanPdf: string) {
    const { db, rfp, item } = setup();
    db.update(package_items).set({ storage_reference: scanPdf, document_type: "solicitation" }).where(eq(package_items.package_item_id, item.package_item_id)).run();
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: item.package_item_id, locator_type: "page", locator_value: "page 1", captured_by: "t" }).returning().get().source_reference_id;
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your approach to the project.", normalized_requirement: "describe your approach to the project.", category: "experience", kind: "question", source_reference_ids: [ref], created_at: "2026-10-01T12:00:00.000Z" }).run();
    return { db, rfp, item };
  }

  it("keeps every passage id when the engine's name joins the reader's", () => {
    expect(layoutReaderOf("pdfjs-layout@1+tesseract-7.0.0-eng-best")).toBe("pdfjs-layout@1");
    expect(layoutReaderOf("pdfjs-layout@1")).toBe("pdfjs-layout@1");
    expect(layoutReaderOf(null)).toBe("");
    // A later version of the PDF rules hashes ids under the first one's name (D-260).
    expect(idReaderOf("pdfjs-layout@2+tesseract-7.0.0-eng-best")).toBe("pdfjs-layout@1");
    expect(idReaderOf(PDF_LAYOUT_READER)).toBe("pdfjs-layout@1");
    expect(idReaderOf(DOCX_READER)).toBe("docx-blocks@1");
    expect(idReaderOf("text-lines@1")).toBe("text-lines@1");
  });

  it("makes the RFP's reads wait for the pages, then reads the file: rows from the scanned pages exist, marked, and wait for a words check", async () => {
    vi.stubEnv("SCAN_READ", "on");
    const page = await renderPdfPage(FAU, 5, { degrade: SCAN_PROFILE });
    const mixed = path.join(dir, "mixed.pdf");
    fs.writeFileSync(mixed, buildPdf([{ text: { str: "Describe your approach to the project and the people who will do the work." } }, { image: page }]));
    const { db, rfp, item } = readBefore(mixed);
    startWorker(db, createExtractStubGateway(), { recover: false });

    const first = await extractText(db, item.package_item_id, { correlation_id: "m1" });
    expect(first.passages.scans.pending).toEqual([2]);
    const before = passagesOf(db, item.package_item_id).map((p) => p.passage_id);
    expect(before.length).toBeGreaterThan(0);
    // The chain's reads wait while the pages are being read, and the sentence names the file.
    expect(scanReadWaiting(db, rfp.rfp_id)).toMatch(/scanned pages of scan\.pdf are still being read/);
    expect(rereadRefusal(db, rfp.rfp_id)).toMatch(/still being read/);
    expect(extractionRefusal(db, rfp.rfp_id)).toMatch(/still being read/);
    expect(scanReadWaiting(db, rfp.rfp_id, "another-file")).toBeNull();

    await drain(db);
    const [job] = jobsOf(db);
    expect(job).toMatchObject({ status: "succeeded" });
    expect(String(job.progress_message)).toContain("Read scan.pdf again");
    expect(scanReadWaiting(db, rfp.rfp_id)).toBeNull();

    // The typed page's passages kept their ids; the scanned page's passages were added beside them.
    const after = passagesOf(db, item.package_item_id);
    const ids = new Set(after.map((p) => p.passage_id));
    for (const id of before) expect(ids.has(id), id).toBe(true);
    expect(after.length).toBeGreaterThan(before.length);
    const scanned = after.filter((p) => (p.style as { ocr?: unknown }).ocr);
    expect(scanned.length).toBeGreaterThan(0);

    // Rows from the scanned pages exist and cite those passages, so the gate and the side-by-side find them.
    const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
    const cited = rows.filter((r) => r.passage_ids?.some((id) => scanned.some((p) => p.passage_id === id)));
    expect(cited.length).toBeGreaterThan(0);
    for (const r of rows) for (const id of r.passage_ids ?? []) expect(db.select().from(document_passages).where(eq(document_passages.passage_id, id)).get(), id).toBeTruthy();
    expect([...textOpenRows(db, rfp.rfp_id).keys()].sort()).toEqual(cited.map((r) => r.requirement_id).sort());
  }, 240_000);

  it("reads one file at a time: two scanned files finishing together are read after the last, one after the other", async () => {
    vi.stubEnv("SCAN_READ", "on");
    const page = await renderPdfPage(FAU, 5, { degrade: SCAN_PROFILE });
    const two = path.join(dir, "two.pdf");
    fs.writeFileSync(two, buildPdf([{ text: { str: "Describe your approach to the project and the people who will do the work." } }, { image: page }]));
    // A different file, so its read is a real run that ends after the first file's (whose words an earlier test already has).
    const other = path.join(dir, "other.pdf");
    fs.writeFileSync(other, buildPdf([{ text: { str: "Describe your approach to the project and the people who will do the work." } }, { image: await renderPdfPage(FAU, 6, { degrade: SCAN_PROFILE }) }]));
    const { db, rfp, item } = readBefore(two);
    const second = db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "scan-2.pdf", normalized_display_name: "Scan 2", captured_by: "t.one", storage_reference: other, mime_type: "application/pdf", document_type: "solicitation" })
      .returning()
      .get();
    const gateway = createExtractStubGateway();
    startWorker(db, gateway, { recover: false });
    // The slow file first, so the quick one finishes while it is still being read.
    await extractText(db, second.package_item_id, { correlation_id: "d2" });
    await extractText(db, item.package_item_id, { correlation_id: "d1" });
    await drain(db);

    const done = jobsOf(db);
    expect(done.map((j) => j.status)).toEqual(["succeeded", "succeeded"]);
    // Each file was read for requirements once, never two reads at the same time on the same rows.
    expect(gateway.calls.filter((c) => c.task_id === "AI-TASK-036")).toHaveLength(2);
    // Each file's line says what its read found, none still waiting on it.
    expect(done.filter((j) => String(j.progress_message).includes("Its requirements are read next."))).toHaveLength(0);
    expect(done.filter((j) => (j.result as { read_pending?: boolean }).read_pending)).toHaveLength(0);
    for (const file of [item.package_item_id, second.package_item_id]) {
      const scanned = passagesOf(db, file).filter((p) => (p.style as { ocr?: unknown }).ocr).map((p) => p.passage_id);
      expect(scanned.length).toBeGreaterThan(0);
      const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
      expect(rows.some((r) => r.passage_ids?.some((id) => scanned.includes(id))), file).toBe(true);
    }
  }, 300_000);

  it("says why when the file's read can't run, on the job's line", async () => {
    vi.stubEnv("SCAN_READ", "on");
    const page = await renderPdfPage(FAU, 5, { degrade: SCAN_PROFILE });
    const one = path.join(dir, "one.pdf");
    fs.writeFileSync(one, buildPdf([{ image: page }]));
    const { db, item } = readBefore(one);
    db.update(package_items).set({ document_type: "terms" }).where(eq(package_items.package_item_id, item.package_item_id)).run();
    startWorker(db, createExtractStubGateway(), { recover: false });
    await extractText(db, item.package_item_id, { correlation_id: "e1" });
    await drain(db);
    expect(String(jobsOf(db)[0].progress_message)).toMatch(/Its requirements were not read from the scanned pages: .*Mark it Read first/);
  }, 180_000);
});
