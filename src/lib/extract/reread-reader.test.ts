import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, portal_checklists, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { extractText } from "@/lib/ingest/extract-text";
import { pdfReader } from "@/lib/ingest/passages/pdf";
import { readPassages } from "@/lib/ingest/passages/store";
import type { LayoutReader } from "@/lib/ingest/passages/types";
import { decomposeRequirements } from "./requirements";
import { rereadRequirements } from "./reread";
import { goneOf, passageFacts } from "./passage-facts";
import { createExtractStubGateway } from "./stub-gateway";

/**
 * A PDF read before the cutting rules' version went up (D-260) and read again after: a passage whose words
 * are the same keeps its id, so the rows people worked on are found again, not written a second time.
 */
const FAU = path.join(process.cwd(), "evals/passages/fau-itn-0008/FAU 2027-ITN-0008-AK.pdf");

describe("Read again after the PDF reader's version went up", () => {
  it("keeps every passage id whose words didn't change, and writes no worked row twice", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "FAU", package_completeness_state: "complete_attested", lifecycle_state: "decision_pending" }).returning().get();
    db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
    const item = db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "FAU.pdf", normalized_display_name: "FAU", captured_by: "t.one", storage_reference: FAU, mime_type: "application/pdf", document_type: "solicitation" })
      .returning()
      .get();
    await extractText(db, item.package_item_id, { correlation_id: "c0" });
    // The read as the first version stored it.
    const current = pdfReader({ scans: false });
    const old: LayoutReader = { name: "pdfjs-layout@1", read: async (f) => ({ ...(await current.read(f)), reader: "pdfjs-layout@1" }) };
    await readPassages(db, item.package_item_id, { reader: old });
    const idsBefore = db.select({ id: document_passages.passage_id }).from(document_passages).all().map((p) => p.id).sort();

    const gateway = createExtractStubGateway();
    await decomposeRequirements(db, gateway, rfp.rfp_id, "c1");
    const worked = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().filter((r) => r.kind === "question");
    expect(worked.length).toBeGreaterThan(0);
    // A person's drafts hold their rows (D-521).
    for (const r of worked) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: "Draft.", edited_by: "joana" }).run();
    const textsBefore = db.select({ t: requirements.requirement_text }).from(requirements).all().map((r) => r.t).sort();

    // Read again cuts the file with today's reader (pdfjs-layout@4).
    await rereadRequirements(db, gateway, rfp.rfp_id, "c2", "nikki.parker");
    const reads = db.select({ id: document_passages.passage_id }).from(document_passages).all().map((p) => p.id).sort();
    expect(reads).toEqual(idsBefore);
    const textsAfter = db.select({ t: requirements.requirement_text }).from(requirements).all().map((r) => r.t).sort();
    expect(textsAfter).toEqual(textsBefore);
    // So no worked row is marked as cut differently; one whose passage the read no longer has is.
    const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
    expect(goneOf(rows, passageFacts(db, rfp.rfp_id, rows).found).size).toBe(0);
    const [first] = worked;
    db.update(requirements).set({ passage_ids: ["a-passage-the-new-read-cut-differently"] }).where(eq(requirements.requirement_id, first.requirement_id)).run();
    const after = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
    expect([...goneOf(after, passageFacts(db, rfp.rfp_id, after).found)]).toEqual([first.requirement_id]);
  }, 120_000);
});
