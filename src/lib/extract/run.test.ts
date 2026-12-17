import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { extractionRefusal, extractionUnfinished, filesAddedSince, finishedLine, requirementsLine } from "./run";

describe("extractionRefusal", () => {
  it("lets extraction run from package ready and during analysis, and says why not otherwise", () => {
    const db = openDb(":memory:");
    const at = (lifecycle_state: (typeof S.rfp_opportunities.$inferInsert)["lifecycle_state"]) =>
      extractionRefusal(db, db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state }).returning().get().rfp_id);
    expect(at("package_ready")).toBeNull();
    expect(at("analysis_in_progress")).toBeNull();
    // D-151: no attestation first; only files that aren't in and read yet hold extraction back.
    expect(at("package_acquisition")).toMatch(/files are in and read/);
    const read = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "package_acquisition" }).returning().get().rfp_id;
    const item = db.insert(S.package_items).values({ rfp_id: read, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "x" }).returning().get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id: read, ordinal: 0, locator_type: "page", locator_value: "1", text: "Scope", char_count: 5 }).run();
    expect(extractionRefusal(db, read)).toBeNull();
    expect(at("lost_closed")).toMatch(/closed/);
    expect(extractionRefusal(db, "nope")).toBe("No such RFP.");
  });

  it("reads a CRM record's files the first time, at whatever stage the CRM placed it", () => {
    const db = openDb(":memory:");
    // The CRM's "Determining whether to respond" lands at Triage with no files and nothing read.
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "decision_pending" }).returning().get().rfp_id;
    expect(extractionRefusal(db, rfp_id)).toMatch(/files are in and read/);
    const item = db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "x" }).returning().get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: "Scope", char_count: 5 }).run();
    expect(extractionRefusal(db, rfp_id)).toBeNull();
    // Once a run finished, it doesn't run again from past analysis.
    db.insert(S.jobs).values({ kind: "extraction", rfp_id, correlation_id: "c", status: "succeeded" }).run();
    expect(extractionRefusal(db, rfp_id)).toMatch(/already ran/);
  });

  it("lets a first read the site's restart stopped part way run again, until a read finishes", () => {
    const db = openDb(":memory:");
    // LBWL: a CRM record at Triage whose first read left rows from some files, then the site restarted.
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "decision_pending" }).returning().get().rfp_id;
    const item = db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "x" }).returning().get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: "Scope", char_count: 5 }).run();
    db.insert(S.requirements).values({ rfp_id, requirement_text: "Describe your approach.", normalized_requirement: "describe your approach", category: "technical" }).run();
    const stopped = db.insert(S.jobs).values({ kind: "extraction", rfp_id, correlation_id: "c", status: "failed", error: "The site restarted while this ran. Run it again." }).returning().get();
    expect(extractionUnfinished(db, rfp_id)).toBe(true);
    expect(extractionRefusal(db, rfp_id)).toBeNull();
    // Read this file reads one file: the rest of the package is still unread.
    db.insert(S.jobs).values({ kind: "reread", rfp_id, correlation_id: "f", status: "succeeded", payload: { package_item_id: item.package_item_id } }).run();
    expect(extractionUnfinished(db, rfp_id)).toBe(true);
    expect(extractionRefusal(db, rfp_id)).toBeNull();
    // Read the RFP again finished since: the package was read whole.
    const reread = db.insert(S.jobs).values({ kind: "reread", rfp_id, correlation_id: "r", status: "succeeded" }).returning().get();
    expect(extractionRefusal(db, rfp_id)).toMatch(/already ran/);
    db.delete(S.jobs).where(eq(S.jobs.job_id, reread.job_id)).run();
    // Or the run itself finished.
    db.update(S.jobs).set({ status: "succeeded" }).where(eq(S.jobs.job_id, stopped.job_id)).run();
    expect(extractionUnfinished(db, rfp_id)).toBe(false);
    expect(extractionRefusal(db, rfp_id)).toMatch(/already ran/);
  });

  it("says it already ran for an RFP whose package was read", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get().rfp_id;
    db.insert(S.requirements).values({ rfp_id, requirement_text: "Describe your approach.", normalized_requirement: "describe your approach", category: "technical" }).run();
    expect(extractionRefusal(db, rfp_id)).toMatch(/already ran/);
  });
});

describe("the requirements read's line and the files added during a read", () => {
  it("counts the parts read, never past the total", () => {
    expect(requirementsLine(12, 30)).toBe("Reading the requirements, part 12 of 30");
    expect(requirementsLine(31, 30)).toBe("Reading the requirements, part 30 of 30");
    expect(requirementsLine(3, 8, true)).toBe("Reading the requirements again, part 3 of 8");
  });

  it("finds a file whose text came in after the fields read started, and only then", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "package_ready" }).returning().get().rfp_id;
    const file = (text_extracted_at: string | null) =>
      db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "x", text_extracted_at }).run();
    file("2026-11-13T17:21:15.000Z");
    expect(filesAddedSince(db, rfp_id, "2026-11-13T17:26:38.000Z")).toBe(false);
    // A file still waiting for its text is not one the fields could read yet.
    file(null);
    expect(filesAddedSince(db, rfp_id, "2026-11-13T17:26:38.000Z")).toBe(false);
    file("2026-11-13T17:29:02.000Z");
    expect(filesAddedSince(db, rfp_id, "2026-11-13T17:26:38.000Z")).toBe(true);
  });
});

describe("the line a finished read leaves", () => {
  it("counts the list, and says apart the rows a stopped read left on it", () => {
    // The 12-17 MTA read: two stopped reads left rows, the third wrote only the rest and said its own count.
    expect(finishedLine({ on_list: 10798, new_rows: 6290, gates: 45, note: "; a file was not read whole; Requirements says which", forms_failed: false })).toBe(
      "10,798 requirements (6,290 new; 4,508 kept from a read that stopped before), 45 gates; a file was not read whole; Requirements says which",
    );
    expect(finishedLine({ on_list: 12, new_rows: 12, gates: 1, note: "", forms_failed: true })).toBe("12 requirements, 1 gate; the required forms were not sorted");
    // Rows the reading rules took off leave the list shorter than what was written: nothing was kept from before.
    expect(finishedLine({ on_list: 10, new_rows: 12, gates: 0, note: "", forms_failed: false })).toBe("10 requirements, 0 gates");
  });
});
