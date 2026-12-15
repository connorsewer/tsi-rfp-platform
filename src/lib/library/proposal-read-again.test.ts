import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideCandidate, libraryInbox } from "./inbox";
import { undoCandidateBatch } from "./inbox-decide";
import { addProposalFile, applyReadAgain, readAgainSince, type ReadAgainDone } from "./proposal-read-again";
import { addedFile, importRead, keepProposalFile, proposalFacts, type ProposalRead } from "./proposal-upload";

/** Invented bid and words: no real buyer. */
const BUYER = "Lakeview Water District";
const SENT = "2026-10-22";
const FILE = "TSI Response to Lakeview Water District.docx";

const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
async function docx(body: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body.join("")}</w:body></w:document>`);
  zip.file("docProps/core.xml", `<?xml version="1.0"?><cp:coreProperties xmlns:cp="c" xmlns:dcterms="d"><dcterms:modified>2026-10-21T15:00:00Z</dcterms:modified></cp:coreProperties>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

const Q = ["5.2.2. Vendor shall code every water billing account.", "5.2.3. Utilizing meter references to keep billing errors low.", "5.2.4. Vendor shall send an audit report each month.", "5.2.5. Vendor shall keep call recordings for two years."];
const A = [
  "TSI Response. TSI codes every billing account with a two person check before any statement leaves the building.",
  "TSI Response. TSI reads meter references against the district's own register and audits five percent of accounts.",
  "TSI Response. TSI sends a monthly audit report with every finding, its cause and the fix, by the fifth business day.",
  "TSI Response. TSI keeps every call recording for two years in encrypted storage that only the quality team can open.",
];
const BODY = [p(Q[0], "TSIQuestionNumber"), p(A[0]), p(Q[1]), p(A[1]), p(Q[2]), p(A[2]), p(Q[3]), p(A[3])];

/** What the reader made of 5.2.2 to 5.2.5 before D-623: two pieces, each two answers merged. */
const MERGED_A = { question: Q[0], answer: `${A[0]}\n${Q[1]}\n${A[1]}` };
const MERGED_B = { question: Q[2], answer: `${A[2]}\n${Q[3]}\n${A[3]}` };
const oldRead = (pieces: Array<{ question: string; answer: string }>): ProposalRead => ({
  format: "word",
  pieces: pieces.map((x, i) => ({ ...x, kind: "question" as const, section: "5.2 Billing", ordinal: i + 1 })),
  left_out: [],
  pricing: 0,
  saved_on: null,
  sheets_read: [],
});

const store = fs.mkdtempSync(path.join(os.tmpdir(), "read-again-"));
afterAll(() => fs.rmSync(store, { recursive: true, force: true }));
const NOW = new Date("2026-12-14T17:00:00Z");
const PAT: Principal = { person_id: "p-pat", actor_id: "pat.morgan", role: "writer", via: "button", correlation_id: "undo-1" };

/** Adds the file as the reader before D-623 read it: the merged pieces, with the file kept on disk. */
function addAsOldReaderDid(db: Db, buffer: Buffer, pieces = [MERGED_A, MERGED_B], file_name = FILE) {
  const checksum = createHash("sha256").update(buffer).digest("hex");
  const kept = keepProposalFile(buffer, file_name, checksum, store);
  const read = oldRead(pieces);
  const facts = proposalFacts(db, { buyer: BUYER, sent_on: SENT }, read, NOW);
  if ("error" in facts) throw new Error(facts.error);
  return importRead(db, { read, facts, kept, checksum, file_name, actor_id: "pat.morgan", via: null, approved_before_sent: false });
}

/** A database with the two invented writers these tests act as. */
function seeded(file = ":memory:"): Db {
  const db = openDb(file);
  db.insert(S.people).values([{ person_id: "pat.morgan", name: "Pat Morgan" }, { person_id: "lee.rivera", name: "Lee Rivera" }]).run();
  return db;
}

const again = async (db: Db, buffer: Buffer, file_name = FILE) =>
  (await addProposalFile(db, { file_name, buffer, buyer: BUYER, sent_on: SENT, actor_id: "lee.rivera", storeDir: store }, NOW)) as ReadAgainDone;
const waiting = (db: Db) => libraryInbox(db).open.filter((c) => c.source === "shipped_answer").map((c) => c.question).sort();
const events = (db: Db) => db.select().from(S.workflow_events).all().length;

describe("reading an added proposal again (D-626)", () => {
  it("day one: the fixed reader's four answers replace the merged one, a decided one stays, and Undo puts it back", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    expect(waiting(db)).toEqual([Q[0], Q[2]]);
    // A person already added the second merged answer to the Library.
    const b = libraryInbox(db).open.find((c) => c.question === Q[2])!;
    expect(decideCandidate(db, { candidate_id: b.id, decision: { as: "new" }, actor_id: "pat.morgan" }).ok).toBe(true);

    const r = await again(db, buffer);
    expect(r.read_again).toBe(true);
    expect(r).toMatchObject({ offered: 2, replaced: 1, kept: 1 });
    expect(r.message).toBe("Read again. Lakeview Water District, sent Oct 22: 2 new or changed answers to decide, 1 earlier answer replaced, 1 earlier answer stays, since someone decided it.");
    // 5.2.2 and 5.2.3 are separate answers now; the merged one left. 5.2.4 and 5.2.5 repeat the entry a person added, which stays.
    expect(waiting(db)).toEqual([Q[0], Q[1]]);
    expect(libraryInbox(db).open.some((c) => c.text.includes(Q[1]))).toBe(false);
    expect(db.select().from(S.content_items).all().some((e) => e.content_text_or_reference.includes(A[2]))).toBe(true);

    const undo = undoCandidateBatch(db, PAT, { batch_id: r.batch_id! });
    expect(undo.message).toBe("Undone. 1 answer brought back.");
    expect(waiting(db)).toEqual([Q[0]]);
    expect(libraryInbox(db).open.find((c) => c.question === Q[0])!.text).toContain(Q[1]);
    expect(undoCandidateBatch(db, PAT, { batch_id: r.batch_id! }).message).toBe("That change was already undone.");
  });

  it("Undo leaves an offered answer someone decided since, and says so", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    const r = await again(db, buffer);
    const c = libraryInbox(db).open.find((x) => x.question === Q[3])!;
    decideCandidate(db, { candidate_id: c.id, decision: { as: "dismiss", note: "Not ours." }, actor_id: "pat.morgan" });
    expect(undoCandidateBatch(db, PAT, { batch_id: r.batch_id! }).message).toBe("Undone. 2 answers brought back. 1 stays, since someone decided it.");
  });

  it("never replaces an answer another file of the same bid still makes", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    // The executive summary, sent the same day, repeats the first merged answer word for word.
    const summary = await docx([p(MERGED_A.question, "TSIQuestionNumber"), p(MERGED_A.answer)]);
    addAsOldReaderDid(db, summary, [MERGED_A], "Lakeview executive summary.docx");
    const r = await again(db, buffer);
    expect(r.replaced).toBe(1);
    expect(libraryInbox(db).open.some((c) => c.text.includes(Q[1]))).toBe(true);
  });

  it("replaces nothing when another file of the bid was read by AI, which cannot be read the same way for free", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    const summary = await docx([p("Summary", "TSIQuestionNumber"), p(A[0])]);
    const checksum = createHash("sha256").update(summary).digest("hex");
    const kept = keepProposalFile(summary, "Lakeview summary.pdf", checksum, store);
    const read = { ...oldRead([{ question: "Summary of the approach.", answer: A[0] }]), format: "pdf" as const };
    const facts = proposalFacts(db, { buyer: BUYER, sent_on: SENT }, read, NOW);
    if ("error" in facts) throw new Error(facts.error);
    importRead(db, { read, facts, kept, checksum, file_name: "Lakeview summary.pdf", actor_id: "pat.morgan", via: null, approved_before_sent: false, reader: { reader: "ai" } });
    const r = await again(db, buffer);
    expect(r).toMatchObject({ offered: 4, replaced: 0, kept: 2 });
  });

  it("Undo of an earlier read whose answers a later read hid says nothing about someone deciding", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    const first = await again(db, buffer);
    // A later read makes the merged answers again (as a reader change might), which hides the first read's four.
    const added = addedFile(db, createHash("sha256").update(buffer).digest("hex"))!;
    await applyReadAgain(db, { added, read: oldRead([MERGED_A, MERGED_B]), checksum: createHash("sha256").update(buffer).digest("hex"), actor_id: "lee.rivera", via: null });
    expect(waiting(db)).toEqual([Q[0], Q[2]]);
    const undo = undoCandidateBatch(db, PAT, { batch_id: first.batch_id! });
    expect(undo.message).not.toContain("decided");
    expect(waiting(db)).toEqual([Q[0], Q[2]]);
  });

  it("the same file and the same reader: nothing changed, and nothing is written", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    await again(db, buffer);
    const n = events(db);
    const rows = db.select().from(S.shipped_answers).all().length;
    const r = await again(db, buffer);
    expect(r).toMatchObject({ batch_id: null, message: "Read again. Nothing changed." });
    expect(events(db)).toBe(n);
    expect(db.select().from(S.shipped_answers).all().length).toBe(rows);
  });

  it("D-624: the script's dry run writes nothing, and --apply reads each proposal added since the day once", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    const n = events(db);
    const dry = await readAgainSince(db, "2026-01-01", { apply: false, actor_id: "lee.rivera" });
    expect(dry).toEqual([expect.objectContaining({ bid: "Lakeview Water District, sent Oct 22", batch_id: null, line: expect.stringContaining("4 new or changed answers to decide, 2 earlier answers replaced") })]);
    expect(events(db)).toBe(n);
    expect(await readAgainSince(db, "2099-01-01", { apply: true, actor_id: "lee.rivera" })).toEqual([]);
    const applied = await readAgainSince(db, "2026-01-01", { apply: true, actor_id: "lee.rivera" });
    expect(applied[0].batch_id).toMatch(/^bulk-/);
    expect(waiting(db)).toEqual([...Q].sort());
  });

  it("after an Undo, reading again offers the answers again; answers it hid never read as someone's decision", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    const first = await again(db, buffer);
    expect(first).toMatchObject({ offered: 4, replaced: 2, kept: 0 });
    undoCandidateBatch(db, PAT, { batch_id: first.batch_id! });
    expect(waiting(db)).toEqual([Q[0], Q[2]]);
    const second = await again(db, buffer);
    expect(second).toMatchObject({ offered: 4, replaced: 2, kept: 0 });
    expect(waiting(db)).toEqual([...Q].sort());
    const third = await again(db, buffer);
    expect(third.message).toBe("Read again. Nothing changed.");
  });

  it("reads again under the bid it was first added as, whatever buyer the person typed now", async () => {
    const db = seeded();
    const buffer = await docx(BODY);
    addAsOldReaderDid(db, buffer);
    const r = (await addProposalFile(db, { file_name: "renamed.docx", buffer, buyer: "Lakeview WD", sent_on: "2026-10-23", actor_id: "lee.rivera", storeDir: store }, NOW)) as ReadAgainDone;
    expect(r.message).toContain("Lakeview Water District, sent Oct 22");
    expect(new Set(db.select().from(S.shipped_answers).all().map((x) => x.bid_key)).size).toBe(1);
  });

  it("the script's dry run waits for the live app's write instead of failing with database is locked", async () => {
    // The live site writes to the same file while the script runs: here another process holds the write lock, writes,
    // and commits a moment later. A transaction that read first and wrote second failed with SQLITE_BUSY_SNAPSHOT.
    const file = path.join(store, `live-${Date.now()}.sqlite`);
    const db = seeded(file);
    addAsOldReaderDid(db, await docx(BODY));
    (db as unknown as { $client: { exec: (sql: string) => void } }).$client.exec("create table app_write (x)");
    const app = spawn(
      process.execPath,
      [
        "-e",
        `const D = require("better-sqlite3"); const d = new D(process.argv[1]); d.pragma("busy_timeout = 5000");
         d.exec("BEGIN IMMEDIATE"); d.exec("insert into app_write values (1)"); console.log("locked");
         setTimeout(() => { d.exec("COMMIT"); d.close(); }, 1500);`,
        file,
      ],
      { cwd: process.cwd() },
    );
    await new Promise<void>((ok, fail) => {
      app.stdout.on("data", (b: Buffer) => b.toString().includes("locked") && ok());
      app.on("error", fail);
    });
    const n = events(db);
    const dry = await readAgainSince(db, "2026-01-01", { apply: false, actor_id: "lee.rivera" });
    expect(dry[0].line).toContain("4 new or changed answers to decide");
    expect(events(db)).toBe(n);
    await new Promise((ok) => app.on("exit", ok));
  }, 20_000);
});
