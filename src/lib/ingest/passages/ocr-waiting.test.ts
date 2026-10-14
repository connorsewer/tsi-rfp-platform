import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { jobs, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { OCR_KIND, readAfterScan } from "./ocr-job";

/** The files that waited for another file's scanned pages, when the last job finishes while another read of the RFP is under way. */
describe("files waiting on scanned pages when another read is under way", () => {
  it("names each waiting file once, and clears every waiting flag so nothing reads them later unasked", async () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "planning" }).returning().get().rfp_id;
    const file = (name: string) => db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "t.one", storage_reference: `unused/${name}` }).returning().get().package_item_id;
    const [a, b, c] = [file("A.pdf"), file("B.pdf"), file("C.pdf")];
    db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
    const stamp = new Date().toISOString();
    // B waited once, C twice (read twice before anything read it).
    for (const f of [b, c, c]) db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: f }, status: "succeeded", result: { read_pending: true }, finished_at: stamp }).run();
    // Another read of the RFP is running, so none of these files can be read now.
    db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "r", payload: {}, status: "running", started_at: stamp, heartbeat_at: stamp }).run();

    const out = await readAfterScan(db, createExtractStubGateway(), rfp_id, a, "c");
    expect(out.deferred).toBe(false);
    expect(out.line).toBe(" Read this file again to read the requirements of the scanned pages of A.pdf, B.pdf, C.pdf.");
    const ocr = db.select().from(jobs).where(eq(jobs.kind, OCR_KIND)).all();
    expect(ocr).toHaveLength(3);
    expect(ocr.filter((j) => (j.result as { read_pending?: boolean }).read_pending)).toHaveLength(0);
  });
});
