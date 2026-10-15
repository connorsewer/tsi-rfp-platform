import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import { ask_files, content_items, package_items, rfp_opportunities } from "@/lib/domain/schema";
import { createStubGateway } from "@/lib/ingest/stub-gateway";
import { addLibraryDocument } from "@/lib/library/document-upload";
import { startPractice } from "@/lib/tour/practice";
import { storeAskFile } from "./files";

// D-218: a file attached in Ask reaches the library or an RFP's Files and checks only through a card
// its own person presses, held to that page's limits when the card is made and again at the press.

const temp = vi.hoisted(() => ({ library: "", chain: [] as unknown[][] }));

// The library's own upload, writing into a folder this test owns rather than data/library.
vi.mock("@/lib/library/document-upload", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/library/document-upload")>();
  return { ...real, addLibraryDocument: (db: Db, input: Parameters<typeof real.addLibraryDocument>[1], now?: Date) => real.addLibraryDocument(db, { ...input, storeDir: temp.library }, now) };
});
// The inventory starts again after files are added, as the page starts it; here it only says it did.
vi.mock("@/lib/chain/steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chain/steps")>()),
  continueChain: (...args: unknown[]) => {
    temp.chain.push(args);
    return "inventory";
  },
}));

const LIBRARY = REGISTRY.library_add_document as unknown as ActionDef;
const PACKAGE = REGISTRY.package_add_files as unknown as ActionDef;
const gateway = createStubGateway();

let db: Db;
let askDir: string;
let rfps: string[] = [];

const asAsk = (actor_id: string, role: Principal["role"] = "writer"): Principal => ({ person_id: `p-${actor_id}`, actor_id, role, via: "ask", correlation_id: `turn-${actor_id}`, turn_id: `turn-${actor_id}` });
const WENDY = asAsk("wendy.one");
const WILL = asAsk("will.two");

const said = (r: unknown) => (isActionRefusal(r) ? r.message : `not refused: ${JSON.stringify(r)}`);
const missing = sentence(REFUSALS.ask_file_missing());

function attach(actor_id: string, name: string, text: string): string {
  const r = storeAskFile(db, actor_id, { name, bytes: Buffer.from(text) }, { dir: askDir });
  if (!r.ok) throw new Error(r.message);
  return r.file.file_id;
}

/** A row as if attached, with no bytes: for sizes a test shouldn't write. */
function attachedRow(actor_id: string, name: string, size_bytes: number): string {
  const file_id = `row-${rfps.length}-${name}-${size_bytes}`;
  db.insert(ask_files).values({ file_id, actor_id, name, ext: path.extname(name).toLowerCase(), mime: "application/pdf", size_bytes, sha256: file_id.padEnd(64, "0"), stored_path: "nowhere", created_at: new Date().toISOString() }).run();
  return file_id;
}

function rfp(values: Partial<typeof rfp_opportunities.$inferInsert> = {}): string {
  const id = db.insert(rfp_opportunities).values({ rfp_name: "Collections services", issuer_name: "Example County", solicitation_number: "RFP-2026-117", ...values }).returning().get().rfp_id;
  rfps.push(id);
  return id;
}

beforeAll(() => {
  temp.library = fs.mkdtempSync(path.join(os.tmpdir(), "ask-library-"));
});
afterAll(() => fs.rmSync(temp.library, { recursive: true, force: true }));

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
  db = openDb(":memory:");
  askDir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-files-"));
  temp.chain = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(askDir, { recursive: true, force: true });
  // addFilesToRfp writes under data/packages/<rfp_id>; leave nothing behind.
  for (const id of rfps) fs.rmSync(path.join("data", "packages", id), { recursive: true, force: true });
  rfps = [];
});

describe("adding an attached file to the library (library_add_document)", () => {
  it("goes on a card that says what lands where, and the press adds it unreviewed as the Library's own upload does", async () => {
    const file_id = attach("wendy.one", "TSI Capabilities Statement 2026.txt", "What TSI does, in a page.");
    const card = await mintCard(db, LIBRARY, WENDY, { file_id, title: "Capabilities statement", doc_type: "document" });
    expect(card).toMatchObject({ ok: true, says: 'Add "TSI Capabilities Statement 2026.txt" (1 KB) to the library as "Capabilities statement" (Document), unreviewed', from: "ask_file" });
    // Nothing is in the library before the press.
    expect(db.select().from(content_items).all()).toEqual([]);

    const ran = await runAction(LIBRARY, WENDY, { file_id, title: "Capabilities statement", doc_type: "document" }, { db });
    expect(ran).toMatchObject({ ok: true, message: "Added to the library as unreviewed.", content_item_id: expect.any(String) });
    const [row] = db.select().from(content_items).all();
    expect(row).toMatchObject({ title: "Capabilities statement", content_item_id: (ran as { content_item_id: string }).content_item_id });
    expect(fs.readdirSync(temp.library).length).toBeGreaterThan(0);

    // The same bytes again would add nothing, so no card is made for them.
    const again = attach("wendy.one", "copy of capabilities.txt", "What TSI does, in a page.");
    expect(said(await mintCard(db, LIBRARY, WENDY, { file_id: again }))).toBe("This file is already in the library as “Capabilities statement”.");
  });

  it("names the document it replaces, and is refused when that document isn't in the library", async () => {
    const old = await addLibraryDocument(db, { file_name: "Business Continuity Plan 2025.txt", buffer: Buffer.from("Recovery in eight hours."), actor_id: "nikki.parker", title: "Business continuity plan" });
    if (!old.ok) throw new Error(old.message);
    const file_id = attach("wendy.one", "Business Continuity Plan 2026.txt", "Recovery in four hours.");
    const card = await mintCard(db, LIBRARY, WENDY, { file_id, title: "Business continuity plan 2026", doc_type: "policy", replaces: old.id });
    expect(card).toMatchObject({ ok: true, says: 'Add "Business Continuity Plan 2026.txt" (1 KB) to the library as "Business continuity plan 2026" (Policy or plan), unreviewed, replacing "Business continuity plan"' });
    expect(said(await mintCard(db, LIBRARY, WENDY, { file_id, replaces: "no-such-document" }))).toBe("The document it replaces isn't in the library any more.");
    expect(await runAction(LIBRARY, WENDY, { file_id, doc_type: "policy", replaces: old.id }, { db })).toMatchObject({ ok: true, message: "Added. “Business continuity plan” is marked replaced by it." });
  });

  it("holds the file to the library's own types and size, whatever Ask took", async () => {
    const zip = attach("wendy.one", "everything.zip", "PK not really");
    expect(said(await mintCard(db, LIBRARY, WENDY, { file_id: zip }))).toBe(".zip can't go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.");
    expect(said(await runAction(LIBRARY, WENDY, { file_id: zip }, { db }))).toBe(".zip can't go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.");
    // Files and checks takes 45 MB; the library takes 40.
    const big = attachedRow("wendy.one", "scan.pdf", 45 * 1024 * 1024);
    expect(said(await mintCard(db, LIBRARY, WENDY, { file_id: big }))).toBe("That file is 45 MB. The library takes files up to 40 MB.");
    expect(db.select().from(content_items).all()).toEqual([]);
  });

  it("reads another person's file, or one that is gone, as missing, on the card and at the press", async () => {
    const file_id = attach("wendy.one", "Bio - Wendy One.pdf", "%PDF bio");
    for (const r of [await mintCard(db, LIBRARY, WILL, { file_id }), await runAction(LIBRARY, WILL, { file_id }, { db })]) expect(said(r)).toBe(missing);
    // A super admin can't name it either.
    expect(said(await runAction(LIBRARY, asAsk("sam.admin", "super_admin"), { file_id }, { db }))).toBe(missing);
    fs.rmSync(db.select().from(ask_files).where(eq(ask_files.file_id, file_id)).get()!.stored_path);
    expect(said(await runAction(LIBRARY, WENDY, { file_id }, { db }))).toBe(missing);
    expect(db.select().from(content_items).all()).toEqual([]);
  });

  it("is refused to a viewer", async () => {
    const file_id = attach("wendy.one", "a.pdf", "%PDF a");
    expect(said(await runAction(LIBRARY, { ...WENDY, role: "viewer" }, { file_id }, { db }))).toBe(sentence(REFUSALS.role_writer()));
  });
});

describe("adding attached files to an RFP's Files and checks (package_add_files)", () => {
  it("goes on one card for all the files, and the press adds them and starts the inventory again", async () => {
    const rfp_id = rfp();
    const file_ids = [attach("wendy.one", "Addendum 2 - revised pricing form.docx", "not really a docx"), attach("wendy.one", "Q&A answers round 2.txt", "Answers to vendor questions.")];
    const card = await mintCard(db, PACKAGE, WENDY, { rfp_id, file_ids, note: "Addendum 2" });
    expect(card).toMatchObject({ ok: true, says: 'Add 2 files to Files and checks for Example County RFP-2026-117: "Addendum 2 - revised pricing form.docx" and "Q&A answers round 2.txt" (1 KB), noted "Addendum 2"', from: "ask_file" });
    expect(db.select().from(package_items).all()).toEqual([]);

    const ran = await runAction(PACKAGE, WENDY, { rfp_id, file_ids, note: "Addendum 2" }, { db, gateway });
    expect(ran).toMatchObject({ ok: true, message: "Added 2 files. The inventory is running again so they're typed.", package_item_ids: [expect.any(String), expect.any(String)] });
    expect(db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all().map((p) => p.original_filename)).toEqual(["Addendum 2 - revised pricing form.docx", "Q&A answers round 2.txt"]);
    expect(temp.chain).toEqual([[db, gateway, rfp_id, "files_added"]]);
  });

  it("is refused for a file that isn't the person's own, on the card and at the press, adding none of them", async () => {
    const rfp_id = rfp();
    const mine = attach("wendy.one", "mine.txt", "mine");
    const theirs = attach("will.two", "theirs.txt", "theirs");
    for (const r of [await mintCard(db, PACKAGE, WENDY, { rfp_id, file_ids: [mine, theirs] }), await runAction(PACKAGE, WENDY, { rfp_id, file_ids: [mine, theirs] }, { db, gateway })]) expect(said(r)).toBe(missing);
    expect(db.select().from(package_items).all()).toEqual([]);
    expect(temp.chain).toEqual([]);
  });

  it("holds a batch to the page's 50 MB", async () => {
    const rfp_id = rfp();
    const file_ids = [attachedRow("wendy.one", "volume 1.pdf", 30 * 1024 * 1024), attachedRow("wendy.one", "volume 2.pdf", 30 * 1024 * 1024)];
    expect(said(await mintCard(db, PACKAGE, WENDY, { rfp_id, file_ids }))).toBe("These files come to more than 50 MB. Add them in smaller batches.");
  });

  it("is refused on a closed RFP and on another person's practice RFP, as the page refuses them", async () => {
    const closed = rfp({ lifecycle_state: "lost_closed" });
    const file_ids = [attach("wendy.one", "late.txt", "late")];
    const closedSays = said(await mintCard(db, PACKAGE, WENDY, { rfp_id: closed, file_ids }));
    expect(closedSays).toBe(sentence(REFUSALS.closed({ state: "lost_closed" })));
    expect(said(await runAction(PACKAGE, WENDY, { rfp_id: closed, file_ids }, { db, gateway }))).toBe(closedSays);

    const practice = startPractice(db, "will.two", new Date("2026-10-15T15:00:00Z"));
    rfps.push(practice);
    for (const r of [await mintCard(db, PACKAGE, WENDY, { rfp_id: practice, file_ids }), await runAction(PACKAGE, WENDY, { rfp_id: practice, file_ids }, { db, gateway })]) expect(said(r)).toBe(sentence(REFUSALS.act_rfp_missing()));
    expect(db.select().from(package_items).all()).toEqual([]);
  });
});
