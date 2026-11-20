import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { jobs, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { startStep } from "@/lib/chain/steps";
import { OCR_KIND, readAfterScan, readScansThatWaited, SCANS_AFTER, scanRequirementsReading } from "./ocr-job";

/** The files that waited for another file's scanned pages, when the last job finishes while another read of the RFP is under way. */
describe("files waiting on scanned pages when another read is under way", () => {
  it("keeps every file waiting while the read runs, and reads them when it finishes (D-545)", async () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "planning" }).returning().get().rfp_id;
    const file = (name: string) => db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "t.one", storage_reference: `unused/${name}` }).returning().get().package_item_id;
    const [a, b, c] = [file("A.pdf"), file("B.pdf"), file("C.pdf")];
    db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
    const stamp = new Date().toISOString();
    // B waited once, C twice (read twice before anything read it).
    for (const f of [b, c, c]) db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: f }, status: "succeeded", result: { read_pending: true }, finished_at: stamp }).run();
    // Another read of the RFP is running (a person read anyway), so none of these files can be read now.
    const read = db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "r", payload: { anyway: true }, status: "running", started_at: stamp, heartbeat_at: stamp }).returning().get().job_id;

    const out = await readAfterScan(db, createExtractStubGateway(), rfp_id, a, "c");
    expect(out).toEqual({ line: " Its requirements are read when the read under way finishes.", deferred: true });
    const pending = () => db.select().from(jobs).where(eq(jobs.kind, OCR_KIND)).all().filter((j) => (j.result as { read_pending?: boolean }).read_pending);
    expect(pending()).toHaveLength(3);

    // The read finishes: the files that waited are read, and no flag is left.
    db.update(jobs).set({ status: "succeeded", finished_at: new Date().toISOString() }).where(eq(jobs.job_id, read)).run();
    await readScansThatWaited(db, createExtractStubGateway(), rfp_id);
    expect(pending()).toHaveLength(0);
  });

  it("starts no second first read while one is under way: the file waits for it (D-545)", async () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "package_ready" }).returning().get().rfp_id;
    const f = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "A.pdf", normalized_display_name: "A.pdf", captured_by: "t.one", storage_reference: "unused/A.pdf" }).returning().get().package_item_id;
    const stamp = new Date().toISOString();
    // A first read a person started anyway, still writing no rows.
    db.insert(jobs).values({ kind: "extraction", rfp_id, correlation_id: "x", payload: { anyway: true }, status: "running", started_at: stamp, heartbeat_at: stamp }).run();
    const out = await readAfterScan(db, createExtractStubGateway(), rfp_id, f, "c");
    expect(out).toEqual({ line: " Its requirements are read when the read under way finishes.", deferred: true });
    expect(db.select().from(jobs).where(eq(jobs.kind, "extraction")).all()).toHaveLength(1);
  });

  it("reads past scanned pages still being read when a person asks, and says their rows come after (D-545)", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const f = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "A.pdf", normalized_display_name: "A.pdf", captured_by: "t.one", storage_reference: "unused/A.pdf" }).returning().get().package_item_id;
    db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
    db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: f }, status: "running", started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() }).run();
    expect(startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l" })).toEqual({ ok: false, message: "The scanned pages of A.pdf are still being read. Signet reads their requirements when they finish." });
    const out = startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l", anyway: true });
    expect(out).toMatchObject({ ok: true, message: expect.stringContaining(SCANS_AFTER) });
    expect(db.select().from(jobs).where(eq(jobs.kind, "reread")).get()?.payload).toMatchObject({ anyway: true });
  });
});

/** State of Minnesota, 4 Nov: a scanned-page job read the file's requirements while a person's Read again read the same rows, and the second failed with "FOREIGN KEY constraint failed". */
describe("a person's Read again while a scanned-page job reads the requirements", () => {
  const setup = () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Minnesota", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "t.one", storage_reference: "unused/RFP.pdf" }).returning().get().package_item_id;
    db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
    const job = (at: string) => db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: file }, status: "succeeded", result: { message: "Read.", reading_requirements: at }, finished_at: at }).returning().get().job_id;
    return { db, rfp_id, file, job };
  };

  it("waits for the scanned-page job's read, and names the file", () => {
    const { db, rfp_id, job } = setup();
    job(new Date().toISOString());
    const out = startStep(db, createExtractStubGateway(), rfp_id, "reread", { actor_id: "connor.l" });
    expect(out).toEqual({ ok: false, message: "The requirements of the scanned pages of RFP.pdf are being read now. Read again once that finishes." });
    expect(db.select().from(jobs).where(eq(jobs.kind, "reread")).all()).toHaveLength(0);
  });

  it("does not wait on a note a restart or deploy left behind, or one past an hour", () => {
    const { db, rfp_id, job } = setup();
    // Written before this process started (the module loaded when this file did): a deploy cut that read short.
    job(new Date(Date.now() - 10 * 60 * 1000).toISOString());
    job(new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString());
    expect(scanRequirementsReading(db, rfp_id)).toBeNull();
  });

  it("names two files at most, then how many more", () => {
    const { db, rfp_id } = setup();
    const at = new Date().toISOString();
    for (const name of ["A.pdf", "B.pdf", "C.pdf", "D.pdf"]) {
      const f = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "t.one", storage_reference: `unused/${name}` }).returning().get().package_item_id;
      db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: f }, status: "succeeded", result: { reading_requirements: at }, finished_at: at }).run();
    }
    expect(scanRequirementsReading(db, rfp_id)).toBe("The requirements of the scanned pages of A.pdf, B.pdf and 2 more files are being read now. Read again once that finishes.");
  });

  it("takes its note off when its read ends, however it ends", async () => {
    const { db, rfp_id, file, job } = setup();
    const id = job(new Date().toISOString());
    await readAfterScan(db, createExtractStubGateway(), rfp_id, file, "c", id);
    expect(db.select().from(jobs).where(eq(jobs.job_id, id)).get()!.result).toEqual({ message: "Read." });
    expect(scanRequirementsReading(db, rfp_id)).toBeNull();
  });
});
