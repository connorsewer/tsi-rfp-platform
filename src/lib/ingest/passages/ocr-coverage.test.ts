import { describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { recordEvent } from "@/lib/domain/events";

const plan = vi.hoisted(() => ({ kind: "requirements" as "requirements" | "addendum" }));
const reads = vi.hoisted(() => ({ n: 0, fail: false }));
vi.mock("@/lib/extract/read-file", () => ({
  readFilePlan: () => ({ kind: plan.kind }),
  readOneFile: async () => {
    reads.n++;
    if (reads.fail) throw new Error("The read stopped.");
    return "Read RFP.pdf.";
  },
}));
const started = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/chain/steps", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/chain/steps")>();
  const { latestCoverage } = await import("@/lib/library/coverage");
  return { ...real, readLibraryAgainIfOnFile: (db: Parameters<typeof latestCoverage>[0], _g: unknown, rfp_id: string) => void (latestCoverage(db, rfp_id) && started.push("coverage")) };
});

const { readAfterScan } = await import("./ocr-job");

/** State of Minnesota, 4 Nov: the scanned-page job read the requirements again, and the library read on file still counted the rows it deleted. */
describe("D-375: the scanned-page job's own read of the requirements", () => {
  const setup = (withCoverage: boolean) => {
    started.length = 0;
    reads.n = 0;
    reads.fail = false;
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Minnesota", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "t.one", storage_reference: "unused/RFP.pdf" }).returning().get().package_item_id;
    db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "x", normalized_requirement: "x", category: "experience", kind: "question", source_reference_ids: [] }).run();
    if (withCoverage)
      recordEvent(db, { correlation_id: "c", rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "library.coverage", related_object_type: "rfp_opportunity", related_object_id: rfp_id, metadata: { counts: {}, unread: 0, rows: [] } });
    return { db, rfp_id, file };
  };

  it("reads the library again, as Read again does, when a library read is on file", async () => {
    plan.kind = "requirements";
    const { db, rfp_id, file } = setup(true);
    await readAfterScan(db, createExtractStubGateway(), rfp_id, file, "c");
    expect(started).toEqual(["coverage"]);
  });

  it("reads the library again when the read replaced rows and then stopped", async () => {
    plan.kind = "requirements";
    const { db, rfp_id, file } = setup(true);
    reads.fail = true;
    const out = await readAfterScan(db, createExtractStubGateway(), rfp_id, file, "c");
    expect(out.line).toContain("were not read");
    expect(started).toEqual(["coverage"]);
  });

  it("starts no library read when none was ever asked for, or when the file is an addendum", async () => {
    plan.kind = "requirements";
    const a = setup(false);
    await readAfterScan(a.db, createExtractStubGateway(), a.rfp_id, a.file, "c");
    expect(reads.n).toBe(1);
    expect(started).toEqual([]);
    plan.kind = "addendum";
    const b = setup(true);
    await readAfterScan(b.db, createExtractStubGateway(), b.rfp_id, b.file, "c");
    expect(reads.n).toBe(1);
    expect(started).toEqual([]);
  });
});
