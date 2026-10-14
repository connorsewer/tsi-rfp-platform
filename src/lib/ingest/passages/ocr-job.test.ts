import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { drain } from "@/lib/chain/queue";
import { document_chunks, jobs, package_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { extractText } from "../extract-text";
import { OCR_KIND } from "./ocr-job";
import { passagesOf, readPassages } from "./store";
import { buildPdf, renderPdfPage, SCAN_PROFILE } from "./scan-fixtures";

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
    const r = await extractText(db, item.package_item_id, { correlation_id: "c1" });
    expect(r.passages.scans.pending).toEqual([1, 2]);
    expect(r.passages.complete).toBe(false);
    const [job] = jobsOf(db);
    expect(job).toMatchObject({ kind: "ocr", progress_message: "Reading 2 scanned pages" });
    expect(job.payload).toEqual({ package_item_id: item.package_item_id });

    await drain(db);
    expect(jobsOf(db)[0]).toMatchObject({ status: "succeeded" });
    expect(String(jobsOf(db)[0].progress_message)).toMatch(/^Read 2 scanned pages \(about \d+% sure\)\.$/);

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
