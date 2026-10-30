import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { packagePage, whatSignetDid } from "./package-page";

// D-283: "What Signet did" comes from what every read already wrote, so files read before it need nothing new.
describe("what Signet did with each file", () => {
  it("derives each state from the file's text, its Read choice and type, and the rows", () => {
    const db = openDb(":memory:");
    const { rfp_id } = db.insert(rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "Florida Atlantic University" }).returning().get();
    const read = "2026-10-01T12:00:00.000Z";
    const file = (name: string, over: Partial<typeof package_items.$inferInsert> = {}) =>
      db
        .insert(package_items)
        .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "nikki.parker", storage_reference: `unused/${name}`, document_type: "unknown", ...over })
        .returning()
        .get();
    // As a file read before D-283 sits on the live site: text taken out, no Read choice, no read job on record.
    const itn = file("ITN.pdf", { document_type: "solicitation", text_extracted_at: read });
    const terms = file("Terms.pdf", { document_type: "terms", text_extracted_at: read, requirements_source: false });
    const failed = file("Broken.pdf");
    const zip = file("Forms.zip");
    const kept = file("BAA.pdf", { document_type: "keep_unread", version_status: "reference" });
    const did = (item: typeof itn) => whatSignetDid(item, packagePage(db, rfp_id)!);

    expect(did(itn)).toBe("Read, listing waits");
    db.insert(requirements).values({ rfp_id, requirement_text: "1.1 Describe your approach.", normalized_requirement: "1.1 describe your approach.", category: "experience", created_at: read }).run();
    expect(did(itn)).toBe("Read and listed");
    expect(did(terms)).toBe("Read, not listed");
    expect(did(failed)).toBe("Could not read it");
    expect(did(zip)).toBe("Stored, no text");
    expect(did(kept)).toBe("Kept without reading");
  });
});
