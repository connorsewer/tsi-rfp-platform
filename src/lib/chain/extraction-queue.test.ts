import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_chunks, extracted_fields, jobs, package_items, portal_checklists, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { drain } from "./queue";
import { latestStepJob, startStep } from "./steps";

/** A newly attested package still reads end to end now that extraction runs as a queue row (D-094 after #195). */
describe("extraction on the queue", () => {
  it("an attested package extracts to requirements and moves into analysis", async () => {
    const db = openDb(":memory:");
    const rfp = db
      .insert(rfp_opportunities)
      .values({ rfp_name: "Queue extraction", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
      .returning()
      .get();
    db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
    const item = db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "tester", storage_reference: "unused/RFP.pdf", document_type: "rfp_main" })
      .returning()
      .get();
    const text = "Proposals are due November 20, 2026 at 5:00 PM. The proponent must carry $5M liability insurance. The proponent shall describe its onboarding approach.";
    db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text, char_count: text.length }).run();

    const gateway = createExtractStubGateway({ cost_usd: 0 });
    expect(startStep(db, gateway, rfp.rfp_id, "extraction").ok).toBe(true);
    await drain(db);

    const job = latestStepJob(db, rfp.rfp_id, "extraction")!;
    expect(job.status).toBe("succeeded");
    expect(db.select().from(jobs).where(eq(jobs.rfp_id, rfp.rfp_id)).all().filter((j) => j.kind === "extraction")).toHaveLength(1);
    expect(db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp.rfp_id)).all().length).toBeGreaterThan(0);
    expect(db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().length).toBeGreaterThan(0);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.lifecycle_state).toBe("analysis_in_progress");
    expect(gateway.calls.map((c) => c.task_id)).toEqual(expect.arrayContaining(["AI-TASK-003", "AI-TASK-036", "AI-TASK-037"]));
  });
});
