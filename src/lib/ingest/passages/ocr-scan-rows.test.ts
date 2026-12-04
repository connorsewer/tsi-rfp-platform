import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { drain, startWorker } from "@/lib/chain/queue";
import { openDb } from "@/lib/domain/db";
import { jobs, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { OCR_KIND, readScansThatWaited } from "./ocr-job";

const failing = new Set<string>();
vi.mock("@/lib/extract/read-file", () => ({
  readFilePlan: () => ({ kind: "main" }),
  readOneFile: async (_db: unknown, _gw: unknown, _rfp: string, file: string) => {
    if (failing.has(file)) throw new Error("The read found no requirements in this file");
    return "Read.";
  },
}));

describe("the scanned pages' read of several files (D-604)", () => {
  it("reads every waiting file when one file's read fails, and says which one failed", async () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
    const file = (name: string) => db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "t.one", storage_reference: `unused/${name}` }).returning().get().package_item_id;
    const [a, b, c] = [file("A.pdf"), file("B.pdf"), file("C.pdf")];
    failing.add(a);
    for (const f of [a, b, c]) db.insert(jobs).values({ kind: OCR_KIND, rfp_id, correlation_id: "c", payload: { package_item_id: f }, status: "succeeded", result: { message: "Scanned.", read_pending: true }, finished_at: new Date().toISOString() }).run();

    startWorker(db, createExtractStubGateway(), { recover: false });
    readScansThatWaited(db, rfp_id);
    await drain(db);

    const line = (f: string) => db.select().from(jobs).where(eq(jobs.kind, OCR_KIND)).all().find((j) => (j.payload as { package_item_id: string }).package_item_id === f)!.progress_message;
    expect(line(a)).toContain("were not read from the scanned pages (The read found no requirements in this file)");
    expect(line(b)).toBe("Scanned. Read.");
    expect(line(c)).toBe("Scanned. Read.");
  });
});
