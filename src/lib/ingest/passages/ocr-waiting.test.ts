import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { drain, startWorker } from "@/lib/chain/queue";
import { openDb, type Db } from "@/lib/domain/db";
import { jobs, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { startStep } from "@/lib/chain/steps";
import { OCR_KIND, readScansThatWaited, SCAN_ROWS_KIND, SCANS_AFTER } from "./ocr-job";

const rfpWith = (state: string, rows: boolean) => {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: state as never }).returning().get().rfp_id;
  if (rows) db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
  const file = (name: string) => db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "t.one", storage_reference: `unused/${name}` }).returning().get().package_item_id;
  return { db, rfp_id, file };
};
const stamp = () => new Date().toISOString();
/** A file whose scanned pages are in and whose requirements wait to be read. */
const waits = (db: Db, rfp_id: string, package_item_id: string) =>
  db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id }, status: "succeeded", result: { message: "Read.", read_pending: true }, finished_at: stamp() }).run();
const running = (db: Db, rfp_id: string, kind: string) =>
  db.insert(jobs).values({ kind, rfp_id, correlation_id: kind, payload: { anyway: true }, status: "running", started_at: stamp(), heartbeat_at: stamp(), claimed_at: stamp() }).returning().get().job_id;
const pending = (db: Db) => db.select().from(jobs).where(eq(jobs.kind, OCR_KIND)).all().filter((j) => (j.result as { read_pending?: boolean }).read_pending);
const ofKind = (db: Db, kind: string) => db.select().from(jobs).where(eq(jobs.kind, kind)).all();

describe("files waiting on scanned pages when another read is under way (D-545, D-604)", () => {
  it("keeps every file waiting while the read runs, and reads them when it finishes", async () => {
    const { db, rfp_id, file } = rfpWith("planning", true);
    const [a, b, c] = [file("A.pdf"), file("B.pdf"), file("C.pdf")];
    // B waited once, C twice (read twice before anything read it).
    for (const f of [a, b, c, c]) waits(db, rfp_id, f);
    const read = running(db, rfp_id, "reread");

    startWorker(db, createExtractStubGateway(), { recover: false });
    readScansThatWaited(db, rfp_id);
    readScansThatWaited(db, rfp_id);
    expect(ofKind(db, SCAN_ROWS_KIND).map((j) => j.status)).toEqual(["queued"]);
    expect(pending(db)).toHaveLength(4);

    db.update(jobs).set({ status: "succeeded", finished_at: stamp() }).where(eq(jobs.job_id, read)).run();
    startWorker(db, createExtractStubGateway(), { recover: false });
    await drain(db);
    expect(pending(db)).toHaveLength(0);
    expect(ofKind(db, SCAN_ROWS_KIND).map((j) => j.status)).toEqual(["succeeded"]);
  });

  it("starts no second first read while one is under way: the file waits for it", async () => {
    const { db, rfp_id, file } = rfpWith("package_ready", false);
    waits(db, rfp_id, file("A.pdf"));
    running(db, rfp_id, "extraction");
    startWorker(db, createExtractStubGateway(), { recover: false });
    readScansThatWaited(db, rfp_id);
    await drain(db);
    expect(ofKind(db, "extraction")).toHaveLength(1);
    expect(ofKind(db, SCAN_ROWS_KIND).map((j) => j.status)).toEqual(["queued"]);
    expect(pending(db)).toHaveLength(1);
  });

  it("reads past scanned pages still being read when a person asks, and says their rows come after", () => {
    const { db, rfp_id, file } = rfpWith("drafting", true);
    const f = file("A.pdf");
    db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: f }, status: "running", started_at: stamp(), heartbeat_at: stamp() }).run();
    expect(startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l" })).toEqual({ ok: false, message: "The scanned pages of A.pdf are still being read. Signet reads their requirements when they finish." });
    const out = startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l", anyway: true });
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining(SCANS_AFTER) });
    expect(ofKind(db, "reread")[0]?.payload).toMatchObject({ anyway: true });
  });

  it("puts a waiting file's read in line after a restart that left none", () => {
    const { db, rfp_id, file } = rfpWith("drafting", true);
    waits(db, rfp_id, file("A.pdf"));
    running(db, rfp_id, "reread");
    startWorker(db, createExtractStubGateway(), { recover: true, bootAt: new Date(Date.now() + 1_000) });
    expect(ofKind(db, SCAN_ROWS_KIND)).toHaveLength(1);
  });
});

/** State of Minnesota, 4 Nov: a scanned-page job read the file's requirements while a person's Read again read the same rows, and the second failed with "FOREIGN KEY constraint failed". */
describe("a person's Read again while the scanned pages' requirements are read (D-374, D-604)", () => {
  it("waits its turn in line, says so, and runs only after that read", () => {
    const { db, rfp_id } = rfpWith("drafting", true);
    running(db, rfp_id, SCAN_ROWS_KIND);
    const out = startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l" });
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining("once the scanned pages' requirements are read") });
    expect(db.select().from(jobs).where(and(eq(jobs.kind, "reread"), eq(jobs.rfp_id, rfp_id))).get()?.status).toBe("queued");
  });

  it("is never refused during the first read: it waits for it, says so, and runs after it (D-545)", async () => {
    const { db, rfp_id } = rfpWith("drafting", true);
    const first = running(db, rfp_id, "extraction");
    startWorker(db, createExtractStubGateway(), { recover: false });
    const out = startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l" });
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining("once the files are read") });
    const reread = () => db.select().from(jobs).where(and(eq(jobs.kind, "reread"), eq(jobs.rfp_id, rfp_id))).get();
    await drain(db);
    expect(reread()?.status).toBe("queued");
    db.update(jobs).set({ status: "succeeded", finished_at: stamp() }).where(eq(jobs.job_id, first)).run();
    startWorker(db, createExtractStubGateway(), { recover: false });
    await drain(db);
    expect(reread()?.status).not.toBe("queued");
    expect(reread()?.started_at).toBeTruthy();
  });
});
