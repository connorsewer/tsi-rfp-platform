import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, verification_ledger, workflow_events } from "@/lib/domain/schema";
import { importDocuments } from "@/lib/retrieve/import/documents";
import { addLibraryDocument, uploadFacts } from "./document-upload";

const NOW = new Date("2026-10-01T12:00:00Z");
const setup = () => ({ db: openDb(":memory:"), storeDir: fs.mkdtempSync(path.join(os.tmpdir(), "upload-")) });
const txt = (s: string) => Buffer.from(s, "utf8");
const item = (db: ReturnType<typeof openDb>, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;

describe("uploadFacts", () => {
  it("reads the name, and a person's corrections win", () => {
    expect(uploadFacts({ file_name: "Certificate of Insurance - TSI Canada - exp 2027-03-31.pdf" }, NOW)).toMatchObject({ doc_type: "insurance_certificate", shelf: "insurance_and_tax", entity: "TSI Canada", valid_through: "2027-03-31" });
    const f = uploadFacts({ file_name: "scan001.pdf", doc_type: "soc_report", entity: "TSI", valid_through: "2027-01-31", title: "SOC 2 Type 2 report" }, NOW);
    expect(f).toMatchObject({ doc_type: "soc_report", shelf: "certifications", title: "SOC 2 Type 2 report", valid_through: "2027-01-31", dated: null });
  });

  it("dates an undated file to the day it was added, and names the person only on a resume or bio", () => {
    expect(uploadFacts({ file_name: "Jane Smith Resume.docx" }, NOW)).toMatchObject({ doc_type: "resume", person: "Jane Smith", dated: "2026-10-01" });
    expect(uploadFacts({ file_name: "notes.pdf", person: "Jane Smith" }, NOW).person).toBeNull();
  });
});

describe("addLibraryDocument", () => {
  it("files a document on its shelf with searchable text and an event under the person's name", async () => {
    const { db, storeDir } = setup();
    const r = await addLibraryDocument(db, { file_name: "Business Continuity Plan 2026.txt", buffer: txt("Recovery time objective is four hours."), actor_id: "nikki.parker", storeDir }, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const row = item(db, r.id);
    expect(row).toMatchObject({ content_type: "attachment", origin: "document_library", trust_status: "imported_unreviewed" });
    expect(row.content_text_or_reference).toContain("four hours");
    expect(row.metadata).toMatchObject({ shelf: "certifications", doc_type: "policy", uploaded: { by: "nikki.parker" } });
    expect(fs.readdirSync(storeDir)).toHaveLength(1);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, r.id)).all();
    expect(ev.map((e) => [e.event_type, e.actor_id])).toContainEqual(["content.created", "nikki.parker"]);
  });

  it("refuses an unknown type, an empty file, and no person", async () => {
    const { db, storeDir } = setup();
    expect((await addLibraryDocument(db, { file_name: "run.exe", buffer: txt("x"), actor_id: "neil.brooks", storeDir })).ok).toBe(false);
    expect((await addLibraryDocument(db, { file_name: "a.pdf", buffer: Buffer.alloc(0), actor_id: "neil.brooks", storeDir })).ok).toBe(false);
    expect((await addLibraryDocument(db, { file_name: "a.txt", buffer: txt("x"), actor_id: " ", storeDir })).ok).toBe(false);
  });

  it("points at the copy already there when the same bytes come again", async () => {
    const { db, storeDir } = setup();
    const a = await addLibraryDocument(db, { file_name: "W9 TSI 2026.txt", buffer: txt("W-9 form"), actor_id: "neil.brooks", storeDir }, NOW);
    const b = await addLibraryDocument(db, { file_name: "copy of w9.txt", buffer: txt("W-9 form"), actor_id: "neil.brooks", storeDir }, NOW);
    expect(b).toMatchObject({ ok: true, duplicate: true });
    expect(a.ok && b.ok && a.id === b.id).toBe(true);
  });

  it("retires the document it replaces, and the folder's version rule leaves that call alone", async () => {
    const { db, storeDir } = setup();
    const old = await addLibraryDocument(db, { file_name: "PCI AOC TSI - exp 2027-06-30.txt", buffer: txt("old attestation"), actor_id: "neil.brooks", storeDir }, NOW);
    if (!old.ok) throw new Error(old.message);
    const next = await addLibraryDocument(db, { file_name: "AOC signed.txt", buffer: txt("new attestation"), actor_id: "neil.brooks", replaces: old.id, storeDir }, NOW);
    if (!next.ok) throw new Error(next.message);
    const was = item(db, old.id);
    expect(was.trust_status).toBe("superseded");
    expect(was.metadata).toMatchObject({ superseded_by: next.id });
    expect(item(db, next.id).trust_status).toBe("imported_unreviewed");
    // D-613: the person's call is in the verification history, as every trust change is.
    expect(db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, old.id)).all()).toMatchObject([{ from_trust_status: "imported_unreviewed", to_trust_status: "superseded", actor_id: "neil.brooks" }]);
    // The old one's later valid-through date doesn't flip it back to current.
    await addLibraryDocument(db, { file_name: "unrelated.txt", buffer: txt("x"), actor_id: "neil.brooks", storeDir }, NOW);
    expect(item(db, old.id).trust_status).toBe("superseded");
  });

  it("a folder import of the same bytes keeps the copy added in the app", async () => {
    const { db, storeDir } = setup();
    const up = await addLibraryDocument(db, { file_name: "scan.txt", title: "Org chart", doc_type: "org_chart", buffer: txt("CEO, CFO"), actor_id: "neil.brooks", storeDir }, NOW);
    if (!up.ok) throw new Error(up.message);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sp-"));
    fs.writeFileSync(path.join(root, "random name.txt"), "CEO, CFO");
    const report = await importDocuments(db, { root, storeDir, now: NOW });
    expect(report.added).toBe(0);
    expect(report.missing).toEqual([]);
    expect(item(db, up.id)).toMatchObject({ title: "Org chart" });
  });
});
