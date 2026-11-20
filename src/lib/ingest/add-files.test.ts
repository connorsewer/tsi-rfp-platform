import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { makeDocxFixture } from "./__fixtures__/make";
import { AddFilesError, addFilesToRfp, packageChanges, safeFilename } from "./add-files";
import { attestPackage } from "./portal-checklist";
import { addPackageItems } from "./store";
import { recordEvent } from "@/lib/domain/events";

const ALL_CHECKS = {
  downloadable_files_checked: true,
  questionnaire_sections_checked: true,
  upload_sections_checked: true,
  q_and_a_checked: true,
  addenda_checked: true,
  submission_instructions_checked: true,
  non_downloadable_content_captured: true,
  hidden_tabs_or_sections_checked: true,
  character_limits_checked: true,
  package_complete: true,
};

let db: Db;
let rfp_id: string;

beforeEach(() => {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Add files test", issuer_name: "Example County" }).returning().get().rfp_id;
});

afterEach(() => {
  // addPackageItems writes under data/packages/<rfp_id>; leave nothing behind.
  fs.rmSync(path.join("data", "packages", rfp_id), { recursive: true, force: true });
});

const file = (original_filename: string, text: string) => ({ original_filename, buffer: Buffer.from(text) });

describe("addFilesToRfp", () => {
  it("stores each file, keeps the note on every captured event, and supersedes nothing new", async () => {
    const result = await addFilesToRfp(db, rfp_id, {
      files: [file("Addendum 2.txt", "Deadline moves a week."), file("Q&A answers.txt", "Answers to vendor questions.")],
      note: "  Addendum 2  ",
      added_by: "nikki.parker",
    });

    expect(result.note).toBe("Addendum 2");
    expect(result.added.map((a) => a.original_filename)).toEqual(["Addendum 2.txt", "Q&A answers.txt"]);
    expect(result.added.every((a) => a.supersedes === null)).toBe(true);
    // Plain text is read like the other formats.
    expect(result.added[0].text).toEqual({ status: "read", chunk_count: 1 });
    expect(result.attested_before).toBeNull();

    const captured = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.captured"))).orderBy(workflow_events.sequence).all();
    expect(captured).toHaveLength(2);
    expect(captured.every((e) => e.metadata.note === "Addendum 2" && e.actor_id === "nikki.parker")).toBe(true);
  });

  it("supersedes a same-named file whether or not the bytes changed", async () => {
    const [first] = (await addFilesToRfp(db, rfp_id, { files: [file("Appendix E.txt", "version one")], added_by: "nikki.parker" })).added;
    const [revised] = (await addFilesToRfp(db, rfp_id, { files: [file("Appendix E.txt", "version two")], added_by: "nikki.parker" })).added;
    const [resent] = (await addFilesToRfp(db, rfp_id, { files: [file("Appendix E.txt", "version two")], added_by: "nikki.parker" })).added;

    expect(revised.supersedes).toEqual({ package_item_id: first.package_item_id, identical_bytes: false, captured_at: expect.any(String), original_filename: "Appendix E.txt" });
    // The chain moves on: the resend replaces the revision, not the first copy.
    expect(resent.supersedes).toEqual({ package_item_id: revised.package_item_id, identical_bytes: true, captured_at: expect.any(String), original_filename: "Appendix E.txt" });

    const superseded = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(workflow_events.sequence).all();
    expect(superseded.map((e) => e.metadata.identical_bytes)).toEqual([false, true]);

    const changes = packageChanges(db, rfp_id);
    expect(changes.superseded_by.get(first.package_item_id)).toBe(revised.package_item_id);
    expect(changes.superseded_by.get(revised.package_item_id)).toBe(resent.package_item_id);
  });

  it("reads text from a document it can parse", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "add-files-"));
    const docx = path.join(tmp, "Addendum 3.docx");
    await makeDocxFixture(docx);
    const [added] = (await addFilesToRfp(db, rfp_id, { files: [{ original_filename: "Addendum 3.docx", buffer: fs.readFileSync(docx) }], added_by: "nikki.parker" })).added;
    expect(added.text.status).toBe("read");
    expect(added.text.status === "read" && added.text.chunk_count).toBeGreaterThan(0);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // D-283: Keep without reading stores and lists the file and takes no text out of it.
  it("keeps a file without reading it: stored and listed as background, with no text", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "add-files-"));
    const docx = path.join(tmp, "HIPAA BAA.docx");
    await makeDocxFixture(docx);
    const [added] = (await addFilesToRfp(db, rfp_id, { files: [{ original_filename: "HIPAA BAA.docx", buffer: fs.readFileSync(docx), background: { kind: "keep_unread" } }], added_by: "nikki.parker" })).added;
    expect(added).toMatchObject({ text: { status: "kept" }, background: "keep_unread" });
    const row = db.select().from(package_items).where(eq(package_items.package_item_id, added.package_item_id)).get()!;
    expect(row).toMatchObject({ document_type: "keep_unread", version_status: "reference", text_extracted_at: null });
    expect(db.select().from(document_chunks).where(eq(document_chunks.package_item_id, added.package_item_id)).all()).toEqual([]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("leaves an attested package's lifecycle and completeness alone and says it was attested first", async () => {
    await attestPackage(db, rfp_id, ALL_CHECKS, "nikki.parker", { correlation_id: "attest" });
    const before = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    // D-151: attesting does not move the lifecycle; reading the files does.
    expect(before.lifecycle_state).toBe("package_acquisition");

    const result = await addFilesToRfp(db, rfp_id, { files: [file("Addendum 1.txt", "late addendum")], note: "Addendum 1", added_by: "nikki.parker" });
    expect(result.attested_before?.attested_by).toBe("nikki.parker");
    expect(result.lifecycle_state).toBe("package_acquisition");

    const after = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(after.lifecycle_state).toBe(before.lifecycle_state);
    expect(after.package_completeness_state).toBe(before.package_completeness_state);

    const changes = packageChanges(db, rfp_id);
    expect(changes.since_attestation.map((f) => [f.original_filename, f.note])).toEqual([["Addendum 1.txt", "Addendum 1"]]);
    expect(changes.inventory_ran).toBe(false);
    expect(changes.since_inventory.map((f) => f.original_filename)).toEqual(["Addendum 1.txt"]);
  });

  it("lists only files captured after the last inventory", async () => {
    // The package as it arrived (intake conversion or the demo loader), not through Add files.
    await addPackageItems(db, rfp_id, [{ buffer: Buffer.from("the original"), original_filename: "Solicitation.txt", source_type: "manual_upload", captured_by: "tester" }], {
      correlation_id: "load",
    });
    expect(packageChanges(db, rfp_id).since_inventory).toEqual([]);
    recordEvent(db, { correlation_id: "inv", rfp_id, event_type: "package.inventory_recorded", actor_type: "system", actor_id: "ingest.runInventory", metadata: {} });
    await addFilesToRfp(db, rfp_id, { files: [file("Addendum 2.txt", "new")], note: "Addendum 2", added_by: "nikki.parker" });

    const changes = packageChanges(db, rfp_id);
    expect(changes.inventory_ran).toBe(true);
    expect(changes.since_inventory.map((f) => [f.original_filename, f.note])).toEqual([["Addendum 2.txt", "Addendum 2"]]);
  });

  it("refuses an unknown RFP, an empty pick and an oversized batch", async () => {
    await expect(addFilesToRfp(db, "no-such-rfp", { files: [file("a.txt", "x")], added_by: "nikki.parker" })).rejects.toThrow(AddFilesError);
    await expect(addFilesToRfp(db, rfp_id, { files: [file("empty.txt", "")], added_by: "nikki.parker" })).rejects.toThrow(/at least one file/);
    const big = { original_filename: "huge.pdf", buffer: Buffer.alloc(50 * 1024 * 1024 + 1) };
    await expect(addFilesToRfp(db, rfp_id, { files: [big], added_by: "nikki.parker" })).rejects.toThrow(/50 MB/);
  });

  it("keeps the person's requirements choice per file, and a revised copy keeps the one it replaces (Nikki, 9 Oct)", async () => {
    const first = await addFilesToRfp(db, rfp_id, {
      files: [{ ...file("FAU RFP.txt", "1.1 Describe your approach."), requirements_source: true }, { ...file("FAU Q&A.txt", "Q: When? A: Friday."), requirements_source: false }, file("Map.txt", "A map.")],
      added_by: "nikki.parker",
    });
    expect(first.had_requirements).toBe(false);
    expect(first.added.map((a) => a.requirements_source)).toEqual([true, false, null]);
    const captured = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.captured"))).orderBy(workflow_events.sequence).all();
    expect(captured.map((e) => e.metadata.requirements_source)).toEqual([true, false, undefined]);

    const revised = await addFilesToRfp(db, rfp_id, { files: [file("FAU Q&A.txt", "Q: When? A: Monday.")], added_by: "nikki.parker" });
    expect(revised.added[0].requirements_source).toBe(false);
  });

  // D-384: "Contract or terms to review" and "Addendum or answers to questions" are kept as the person's type, so the inventory keeps them.
  it("records a type the person chose as a correction under their name", async () => {
    const r = await addFilesToRfp(db, rfp_id, {
      files: [{ ...file("Sample Agreement.txt", "1. Indemnification."), requirements_source: true, document_type: "terms" }, { ...file("Addendum 1.txt", "Due date moves."), requirements_source: false, document_type: "addendum" }],
      added_by: "neil.harper",
    });
    const rows = r.added.map((a) => db.select().from(package_items).where(eq(package_items.package_item_id, a.package_item_id)).get()!);
    expect(rows.map((x) => [x.document_type, x.version_status, x.requirements_source])).toEqual([["terms", rows[0].version_status, true], ["addendum", "addendum", false]]);
    const fixes = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.corrected"))).all();
    expect(fixes.map((e) => e.actor_id)).toEqual(["neil.harper", "neil.harper"]);
  });
});

describe("safeFilename", () => {
  it("keeps the name and drops any path", () => {
    expect(safeFilename("Addendum 2 (final).pdf")).toBe("Addendum 2 (final).pdf");
    expect(safeFilename("../../etc/passwd")).toBe("passwd");
    expect(safeFilename("C:\\Users\\nikki\\Addendum.pdf")).toBe("Addendum.pdf");
    expect(safeFilename("..")).toBe("unnamed file");
  });
});
