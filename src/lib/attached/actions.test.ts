import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import { ask_files, content_items, document_imports, domain_owners, intake_events, package_items, people, proposed_changes, requirements, response_items, rfp_opportunities, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { NO_MARKERS } from "@/lib/export/upload";
import { answersWorkingCopy, libraryWorkingCopy } from "@/lib/export/word";
import { contentHash } from "@/lib/library/edit";
import { createStubGateway } from "@/lib/ingest/stub-gateway";
import { addLibraryDocument } from "@/lib/library/document-upload";
import { startPractice } from "@/lib/tour/practice";
import { storeAskFile } from "./files";
import { undoTurn } from "@/lib/ask/undo";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";

// D-218: a file attached in Ask reaches the library, an RFP, Intake or a person's page only through a card
// its own person presses, held to that page's limits when the card is made and again at the press.

const temp = vi.hoisted(() => ({ library: "", proposals: "", chain: [] as unknown[][], classified: [] as string[][] }));

// The library's own upload, writing into a folder this test owns rather than data/library.
vi.mock("@/lib/library/document-upload", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/library/document-upload")>();
  return { ...real, addLibraryDocument: (db: Db, input: Parameters<typeof real.addLibraryDocument>[1], now?: Date) => real.addLibraryDocument(db, { ...input, storeDir: temp.library }, now) };
});
// D-254: an added proposal's Word file is kept in a folder this test owns too.
vi.mock("@/lib/library/proposal-upload", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/library/proposal-upload")>();
  return { ...real, addSubmittedProposal: (db: Db, input: Parameters<typeof real.addSubmittedProposal>[1], now?: Date) => real.addSubmittedProposal(db, { ...input, storeDir: temp.proposals }, now) };
});
// The inventory starts again after files are added, as the page starts it; here it only says it did.
vi.mock("@/lib/chain/steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chain/steps")>()),
  continueChain: (...args: unknown[]) => {
    temp.chain.push(args);
    return "inventory";
  },
}));

// Emails imported are read as they arrive, as the page reads them; here the read only says it started.
vi.mock("@/lib/intake/auto-classify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/intake/auto-classify")>()),
  classifyInBackground: (_db: unknown, _gateway: unknown, ids: readonly string[]) => void temp.classified.push([...ids]),
}));

const LIBRARY = REGISTRY.library_add_document as unknown as ActionDef;
const LIBRARY_COPY = REGISTRY.library_upload_copy as unknown as ActionDef;
const PROPOSAL = REGISTRY.library_add_proposal as unknown as ActionDef;
const APPROVED_PROPOSAL = REGISTRY.library_add_approved_proposal as unknown as ActionDef;
const RFP_COPY = REGISTRY.rfp_upload_edited_copy as unknown as ActionDef;
const EMAILS = REGISTRY.intake_import_emails as unknown as ActionDef;
const PERSON_FILE = REGISTRY.person_add_file as unknown as ActionDef;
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

function attach(actor_id: string, name: string, text: string | Buffer): string {
  const r = storeAskFile(db, actor_id, { name, bytes: Buffer.isBuffer(text) ? text : Buffer.from(text) }, { dir: askDir });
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

// An edited copy is kept where the page keeps it (data/uploads/<rfp_id or "library">); the test takes back what it adds.
const UPLOADS = path.join("data", "uploads");
const uploadsBefore = () => new Set(fs.existsSync(path.join(UPLOADS, "library")) ? fs.readdirSync(path.join(UPLOADS, "library")) : []);
let keptBefore = new Set<string>();

beforeAll(() => {
  temp.library = fs.mkdtempSync(path.join(os.tmpdir(), "ask-library-"));
  temp.proposals = fs.mkdtempSync(path.join(os.tmpdir(), "ask-proposals-"));
});
afterAll(() => {
  fs.rmSync(temp.library, { recursive: true, force: true });
  fs.rmSync(temp.proposals, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
  db = openDb(":memory:");
  askDir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-files-"));
  vi.stubEnv("INTAKE_STAGE_DIR", path.join(askDir, "intake"));
  temp.chain = [];
  temp.classified = [];
  keptBefore = uploadsBefore();
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(askDir, { recursive: true, force: true });
  // addFilesToRfp writes under data/packages/<rfp_id>; leave nothing behind.
  for (const id of rfps) for (const dir of ["packages", "uploads"]) fs.rmSync(path.join("data", dir, id), { recursive: true, force: true });
  for (const name of uploadsBefore()) if (!keptBefore.has(name)) fs.rmSync(path.join(UPLOADS, "library", name), { force: true });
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

  it("is taken back by Undo this turn while nobody built on it: the entry leaves and the record keeps both events (D-639)", async () => {
    const base: Principal = { ...WENDY, turn_id: undefined, correlation_id: "ask.wendy.one" };
    const opened = openConversation(db, base, { scope: "library", title: "Files" });
    if (!opened.ok) throw new Error(opened.message);
    const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Add this policy." }], tier: "fast" });
    if (!started.ok) throw new Error(started.message);
    endTurn(db, started.turn_id, "done");
    const inTurn: Principal = { ...base, correlation_id: started.turn_id, turn_id: started.turn_id };
    const file_id = attach("wendy.one", "Policy on records 2026.txt", "Records are kept seven years.");
    expect(await runAction(LIBRARY, inTurn, { file_id, doc_type: "policy" }, { db })).toMatchObject({ ok: true });
    const atButton: Principal = { ...base, via: "button", correlation_id: "undo-wendy" };
    expect(undoTurn(db, atButton, started.turn_id)).toMatchObject({ ok: true, reversed: [expect.any(String)], kept: [] });
    expect(db.select().from(content_items).all()).toEqual([]);
    const kinds = db.select({ t: workflow_events.event_type }).from(workflow_events).all().map((e) => e.t);
    expect(kinds).toEqual(expect.arrayContaining(["content.created", "content.deleted"]));
  });

  it("names the document it replaces, and is refused when that document is not in the library", async () => {
    const old = await addLibraryDocument(db, { file_name: "Business Continuity Plan 2025.txt", buffer: Buffer.from("Recovery in eight hours."), actor_id: "nikki.parker", title: "Business continuity plan" });
    if (!old.ok) throw new Error(old.message);
    const file_id = attach("wendy.one", "Business Continuity Plan 2026.txt", "Recovery in four hours.");
    const card = await mintCard(db, LIBRARY, WENDY, { file_id, title: "Business continuity plan 2026", doc_type: "policy", replaces: old.id });
    expect(card).toMatchObject({ ok: true, says: 'Add "Business Continuity Plan 2026.txt" (1 KB) to the library as "Business continuity plan 2026" (Policy or plan), unreviewed, replacing "Business continuity plan"' });
    expect(said(await mintCard(db, LIBRARY, WENDY, { file_id, replaces: "no-such-document" }))).toBe("The document it replaces is not in the library any more.");
    expect(await runAction(LIBRARY, WENDY, { file_id, doc_type: "policy", replaces: old.id }, { db })).toMatchObject({ ok: true, message: "Added. “Business continuity plan” is marked replaced by it." });
  });

  it("holds the file to the library's own types and size, whatever Ask took", async () => {
    const zip = attach("wendy.one", "everything.zip", "PK not really");
    expect(said(await mintCard(db, LIBRARY, WENDY, { file_id: zip }))).toBe(".zip cannot go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.");
    expect(said(await runAction(LIBRARY, WENDY, { file_id: zip }, { db }))).toBe(".zip cannot go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.");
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
    expect(ran).toMatchObject({ ok: true, message: "Added 2 files. The inventory is running again so they are typed.", package_item_ids: [expect.any(String), expect.any(String)] });
    expect(db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all().map((p) => p.original_filename)).toEqual(["Addendum 2 - revised pricing form.docx", "Q&A answers round 2.txt"]);
    expect(temp.chain).toEqual([[db, gateway, rfp_id, "files_added"]]);
  });

  it("is refused for a file that is not the person's own, on the card and at the press, adding none of them", async () => {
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

/** Plays the part of Word: swaps text in a working copy's document. */
async function editInWord(buffer: Buffer, from: string, to: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")!.async("string");
  expect(xml).toContain(from);
  zip.file("word/document.xml", xml.replace(from, to));
  return zip.generateAsync({ type: "nodebuffer" });
}

/** A Word file with none of the app's answer boxes in it: retyped, or a new document. */
async function plainDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file("word/document.xml", '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Retyped answers.</w:t></w:r></w:p></w:body></w:document>');
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("adding a submitted proposal (library_add_proposal, D-254)", () => {
  async function response() {
    const zip = new JSZip();
    const q = (text: string) => `<w:p><w:pPr><w:pStyle w:val="TSIQuestionNumber"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const a = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
    zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${q("Describe your call centers.")}${a("Three US call centers staffed by trained agents answer patient calls from eight to eight.")}${q("State your pricing.")}${a("Pricing is 18 percent.")}</w:body></w:document>`);
    return zip.generateAsync({ type: "nodebuffer" });
  }

  it("goes on a card that names the buyer, the day and the answers in it, and the press keeps them for From RFPs without touching an entry", async () => {
    const file_id = attach("wendy.one", "TSI Response to Denver Health.docx", await response());
    const input = { file_id, buyer: "Denver Health", sent_on: "2026-10-01" };
    const card = await mintCard(db, PROPOSAL, WENDY, input);
    expect(card).toMatchObject({ ok: true, says: expect.stringMatching(/^Add "TSI Response to Denver Health\.docx" \(\d+ KB\) as the proposal sent to "Denver Health" on 2026-10-01: 1 answer matched against the library\./), from: "ask_file" });
    expect(db.select().from(shipped_answers).all()).toEqual([]);

    const ran = await runAction(PROPOSAL, WENDY, input, { db });
    expect(ran).toMatchObject({ ok: true, message: "Found 1 question with its answer. Left out: 1 pricing answer. Of the answers found, 1 is new to the library. New and reworded answers wait in From RFPs for a person to decide." });
    expect(db.select().from(shipped_answers).all()).toMatchObject([{ buyer: "Denver Health", shipped_on: "2026-10-01", match: "new" }]);
    expect(db.select().from(content_items).all()).toEqual([]);
    // The Word file is kept, as the Library's own upload keeps it.
    const kept = (db.select().from(workflow_events).all().find((e) => e.event_type === "content.shipped_imported")!.metadata as { checksum: string }).checksum;
    expect(fs.existsSync(path.join(temp.proposals, `${kept}.docx`))).toBe(true);
  });

  it("reads an Excel response the same way, keeping each answer with its question (D-533)", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Questionnaire").addRows([
      ["ID", "Question", "Response"],
      ["1", "Describe your call centers.", "Three US call centers staffed by trained agents answer patient calls from eight to eight."],
      ["2", "Describe your hold times.", ""],
    ]);
    const file_id = attach("wendy.one", "TSI Response to Denver Health.xlsx", Buffer.from(await book.xlsx.writeBuffer()));
    const card = await mintCard(db, PROPOSAL, WENDY, { file_id, buyer: "Denver Health", sent_on: "2026-10-01" });
    expect(card).toMatchObject({ ok: true, says: expect.stringContaining("1 answer matched against the library. Found 1 question with its answer on 1 sheet. Repeats") });
  });

  it("is refused for a file that is not a response type, a file that is not what its name says, and another person's file, before anything is kept", async () => {
    expect(said(await mintCard(db, PROPOSAL, WENDY, { file_id: attach("wendy.one", "proposal.xls", "x"), buyer: "Denver Health" }))).toMatch(/\.docx/);
    expect(said(await mintCard(db, PROPOSAL, WENDY, { file_id: attach("wendy.one", "proposal.pdf", "%PDF"), buyer: "Denver Health" }))).toBe("That file could not be read as a PDF.");
    const theirs = attach("will.two", "theirs.docx", await response());
    for (const r of [await mintCard(db, PROPOSAL, WENDY, { file_id: theirs, buyer: "Denver Health" }), await runAction(PROPOSAL, WENDY, { file_id: theirs, buyer: "Denver Health" }, { db })]) expect(said(r)).toBe(missing);
    expect(db.select().from(shipped_answers).all()).toEqual([]);
  });
});

describe("adding a proposal TSI approved before it was sent (library_add_approved_proposal, D-380)", () => {
  async function response() {
    const zip = new JSZip();
    const q = (text: string) => `<w:p><w:pPr><w:pStyle w:val="TSIQuestionNumber"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const a = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
    zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${q("Describe your call centers.")}${a("Three US call centers staffed by trained agents answer patient calls from eight to eight.")}</w:body></w:document>`);
    return zip.generateAsync({ type: "nodebuffer" });
  }

  const NIKKI = asAsk("wendy.one", "super_admin");

  it("is a super admin's: a writer gets no card and no run", async () => {
    const file_id = attach("wendy.one", "TSI Response to Denver Health.docx", await response());
    const input = { file_id, buyer: "Denver Health", sent_on: "2026-10-01", approved_before_sent: true };
    for (const r of [await mintCard(db, APPROVED_PROPOSAL, WENDY, input), await runAction(APPROVED_PROPOSAL, WENDY, input, { db })]) expect(isActionRefusal(r)).toBe(true);
    expect(db.select().from(shipped_answers).all()).toEqual([]);
  });

  it("names the approval, its condition and its missing Undo on the card, and only the person's box lets the press approve", async () => {
    const file_id = attach("wendy.one", "TSI Response to Denver Health.docx", await response());
    const input = { file_id, buyer: "Denver Health", sent_on: "2026-10-01" };
    const card = await mintCard(db, APPROVED_PROPOSAL, NIKKI, input);
    expect(card).toMatchObject({ ok: true, says: expect.stringContaining('approve them under your name, with the condition "Approved as sent to Denver Health, Oct 1, 2026."'), from: "ask_file" });
    expect(card).toMatchObject({ says: expect.stringContaining("This card has no Undo: each approval can be taken back on the entry's page") });

    // Without the box (Ask never sets it), nothing is kept or approved.
    for (const box of [undefined, null, false]) expect(said(await runAction(APPROVED_PROPOSAL, NIKKI, { ...input, approved_before_sent: box }, { db }))).toMatch(/^Select TSI approved this proposal before it was sent/);
    expect(db.select().from(shipped_answers).all()).toEqual([]);
    expect(db.select().from(content_items).all()).toEqual([]);

    const ran = await runAction(APPROVED_PROPOSAL, NIKKI, { ...input, approved_before_sent: true }, { db });
    expect(ran).toMatchObject({ ok: true, message: expect.stringMatching(/^1 answer found in the proposal to Denver Health\./), batch_id: expect.stringMatching(/^bulk-/), undoable: true });
    expect(db.select().from(content_items).all()).toMatchObject([{ title: "Describe your call centers." }]);
  });

  it("needs the day it was sent", async () => {
    const file_id = attach("wendy.one", "TSI Response to Denver Health.docx", await response());
    expect(isActionRefusal(await runAction(APPROVED_PROPOSAL, NIKKI, { file_id, buyer: "Denver Health", approved_before_sent: true }, { db }))).toBe(true);
    expect(db.select().from(shipped_answers).all()).toEqual([]);
  });
});

describe("uploading the library's edited copy (library_upload_copy)", () => {
  async function editedCopy() {
    const entry = db.insert(content_items).values({ title: "Payment options", content_type: "atomic_answer", content_text_or_reference: "Mail, phone and online.", content_hash: contentHash("Payment options", "Mail, phone and online."), origin: "responsive_export" }).returning().get();
    const { buffer } = await libraryWorkingCopy(db, [entry.content_item_id]);
    return { entry, bytes: await editInWord(buffer, "Mail, phone and online.", "Mail, phone, online and ACH.") };
  }

  it("goes on a card that counts the entries in it, and the press proposes each change for a person, as the Library's upload does", async () => {
    const { bytes } = await editedCopy();
    const file_id = attach("wendy.one", "Library entries - edited.docx", bytes);
    const card = await mintCard(db, LIBRARY_COPY, WENDY, { file_id });
    expect(card).toMatchObject({ ok: true, says: expect.stringMatching(/^Upload "Library entries - edited\.docx" \(\d+ KB\) as the library's edited copy: 1 entry from the app is in it, and each change waits for a person to accept it$/), from: "ask_file" });
    expect(db.select().from(document_imports).all()).toEqual([]);

    const ran = await runAction(LIBRARY_COPY, WENDY, { file_id }, { db });
    expect(ran).toMatchObject({ ok: true, message: "1 entry changed.", href: expect.stringMatching(/^\/content\/changes\//) });
    expect(db.select().from(document_imports).all()).toMatchObject([{ rfp_id: null, file_name: "Library entries - edited.docx", uploaded_by: "wendy.one" }]);
    // The entry itself waits: a change proposed from the copy (beside Ask's own card), nothing written to it.
    expect(db.select().from(proposed_changes).all().filter((c) => c.source === "word")).toHaveLength(1);
    expect(db.select().from(content_items).get()).toMatchObject({ content_text_or_reference: "Mail, phone and online." });
  });

  it("is refused for a file that is not a Word copy from the app, and for another person's file, before anything is kept", async () => {
    expect(said(await mintCard(db, LIBRARY_COPY, WENDY, { file_id: attach("wendy.one", "notes.txt", "notes") }))).toBe("That file is not a Word document (.docx).");
    const plain = attach("wendy.one", "retyped.docx", await plainDocx());
    expect(said(await mintCard(db, LIBRARY_COPY, WENDY, { file_id: plain }))).toBe(NO_MARKERS);
    expect(said(await runAction(LIBRARY_COPY, WENDY, { file_id: plain }, { db }))).toBe(NO_MARKERS);
    const { bytes } = await editedCopy();
    const theirs = attach("will.two", "theirs.docx", bytes);
    for (const r of [await mintCard(db, LIBRARY_COPY, WENDY, { file_id: theirs }), await runAction(LIBRARY_COPY, WENDY, { file_id: theirs }, { db })]) expect(said(r)).toBe(missing);
    expect(db.select().from(document_imports).all()).toEqual([]);
  });
});

describe("uploading an RFP's edited copy (rfp_upload_edited_copy)", () => {
  async function editedCopy(rfp_id: string) {
    const req = db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "Question 4.01", normalized_requirement: "4.01", category: "security", source_label: "4.01" }).returning().get();
    db.insert(response_items).values({ rfp_id, requirement_id: req.requirement_id, version: 1, response_text: "MFA for every account." }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    return editInWord(buffer, "MFA for every account.", "MFA for every account, reviewed quarterly.");
  }

  it("goes on a card that names the RFP and counts its answers, and the press proposes each change as the RFP's upload does", async () => {
    const rfp_id = rfp();
    const file_id = attach("wendy.one", "Example County - edited.docx", await editedCopy(rfp_id));
    const card = await mintCard(db, RFP_COPY, WENDY, { rfp_id, file_id });
    expect(card).toMatchObject({ ok: true, says: expect.stringMatching(/^Upload "Example County - edited\.docx" \(\d+ KB\) as the edited copy of Example County RFP-2026-117: 1 answer from the app is in it, and each change waits for a person to accept it$/) });
    expect(db.select().from(document_imports).all()).toEqual([]);

    const ran = await runAction(RFP_COPY, WENDY, { rfp_id, file_id }, { db });
    expect(ran).toMatchObject({ ok: true, message: "1 answer changed.", href: expect.stringMatching(new RegExp(`^/rfps/${rfp_id}/export/changes/`)) });
    expect(db.select().from(document_imports).all()).toMatchObject([{ rfp_id, uploaded_by: "wendy.one" }]);
    expect(db.select().from(response_items).all()).toHaveLength(1);
  });

  it("is refused on a closed RFP and on another person's practice RFP, as every act on an RFP is", async () => {
    const closed = rfp({ lifecycle_state: "lost_closed" });
    const file_id = attach("wendy.one", "late.docx", await editedCopy(closed));
    expect(said(await mintCard(db, RFP_COPY, WENDY, { rfp_id: closed, file_id }))).toBe(sentence(REFUSALS.closed({ state: "lost_closed" })));
    const practice = startPractice(db, "will.two", new Date("2026-10-15T15:00:00Z"));
    rfps.push(practice);
    expect(said(await runAction(RFP_COPY, WENDY, { rfp_id: practice, file_id }, { db }))).toBe(sentence(REFUSALS.act_rfp_missing()));
    expect(db.select().from(document_imports).all()).toEqual([]);
  });
});

describe("importing attached emails into Intake (intake_import_emails)", () => {
  const NOTICE = fs.readFileSync(path.join(__dirname, "..", "intake", "mailbox", "__fixtures__", "riverbend-rfp-notice.eml"));

  it("goes on a card that names the files and where they came through, and the press imports them and reads each as it arrives", async () => {
    const file_id = attach("wendy.one", "Riverbend notice.eml", NOTICE);
    const card = await mintCard(db, EMAILS, WENDY, { file_ids: [file_id], source_channel: "shared_mailbox" });
    expect(card).toMatchObject({ ok: true, says: expect.stringMatching(/^Import 1 email into Intake, as arriving through the shared RFP mailbox: "Riverbend notice\.eml" \(\d+ KB\)$/), from: "ask_file" });
    expect(db.select().from(intake_events).all()).toEqual([]);

    const ran = await runAction(EMAILS, WENDY, { file_ids: [file_id], source_channel: "shared_mailbox" }, { db, gateway });
    expect(ran).toMatchObject({ ok: true, message: "Imported 1 email into Intake. Each is read as it arrives.", imported: 1 });
    const [row] = db.select().from(intake_events).all();
    expect(row).toMatchObject({ source_channel: "shared_mailbox" });
    expect(temp.classified).toEqual([[row.intake_event_id]]);

    // The same email again is already there, as the page says.
    expect(await runAction(EMAILS, WENDY, { file_ids: [attach("wendy.one", "again.eml", NOTICE)], source_channel: "shared_mailbox" }, { db, gateway })).toMatchObject({ ok: true, message: "No email was imported, 1 was already there." });
  });

  it("takes .eml files only, and only the person's own", async () => {
    const pdf = attach("wendy.one", "Notice.pdf", "%PDF notice");
    expect(said(await mintCard(db, EMAILS, WENDY, { file_ids: [pdf], source_channel: "shared_mailbox" }))).toBe('"Notice.pdf" is not an email file. Import emails takes .eml files.');
    const theirs = attach("will.two", "theirs.eml", NOTICE);
    for (const r of [await mintCard(db, EMAILS, WENDY, { file_ids: [theirs], source_channel: "aggregator_email" }), await runAction(EMAILS, WENDY, { file_ids: [theirs], source_channel: "aggregator_email" }, { db, gateway })]) expect(said(r)).toBe(missing);
    expect(db.select().from(intake_events).all()).toEqual([]);
    expect(temp.classified).toEqual([]);
  });
});

describe("adding an attached file to a person's page (person_add_file)", () => {
  const SAM = asAsk("sam.admin", "super_admin");
  const xena = () => db.insert(people).values({ name: "Xena Patel" }).returning().get().person_id;

  it("is a super admin's, on a card naming the person and the title, and the press adds it as People's own Add a file does", async () => {
    const person_id = xena();
    const file_id = attach("sam.admin", "Xena Patel resume 2026.txt", "Xena Patel, security operations.");
    const card = await mintCard(db, PERSON_FILE, SAM, { file_id, person_id, doc_type: "resume", title: "Xena Patel, résumé" });
    expect(card).toMatchObject({ ok: true, says: 'Add "Xena Patel resume 2026.txt" (1 KB) to People as Xena Patel\'s résumé, "Xena Patel, résumé", unreviewed', from: "ask_file" });
    expect(db.select().from(content_items).all()).toEqual([]);

    expect(await runAction(PERSON_FILE, SAM, { file_id, person_id, doc_type: "resume", title: "Xena Patel, résumé" }, { db })).toMatchObject({ ok: true, message: "Added to People as unreviewed." });
    expect(db.select().from(content_items).all()).toMatchObject([{ title: "Xena Patel, résumé" }]);

    // A writer has no such act.
    const mine = attach("wendy.one", "bio.txt", "Wendy's bio.");
    expect(said(await runAction(PERSON_FILE, WENDY, { file_id: mine, person_id, doc_type: "bio" }, { db }))).toBe(sentence(REFUSALS.role_super_admin()));
  });

  it("is refused for someone not on People, someone who has left, and another person's file", async () => {
    const file_id = attach("sam.admin", "bio.txt", "A bio.");
    expect(said(await mintCard(db, PERSON_FILE, SAM, { file_id, person_id: "no-such-person", doc_type: "bio" }))).toBe("That person is not on People.");
    const person_id = xena();
    db.insert(domain_owners).values({ person_id, domain: "information_security", subdomain: "Controls", role_type: "primary", effective_from: "2026-01-01T00:00:00Z", effective_to: "2026-10-01T00:00:00Z" }).run();
    expect(said(await mintCard(db, PERSON_FILE, SAM, { file_id, person_id, doc_type: "bio" }))).toBe("Xena Patel is marked as left, so no file is added for them.");
    const theirs = attach("wendy.one", "theirs.txt", "Theirs.");
    expect(said(await runAction(PERSON_FILE, SAM, { file_id: theirs, person_id, doc_type: "bio" }, { db }))).toBe(missing);
    expect(db.select().from(content_items).all()).toEqual([]);
  });
});

