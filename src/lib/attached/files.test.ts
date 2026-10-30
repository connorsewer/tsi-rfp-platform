import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ask_files } from "@/lib/domain/schema";
import { ASK_FILE_LIMITS, cleanName, fileBytes, ownFile, ownFiles, storeAskFile, type AskFileRow } from "./files";

// D-218: a file attached in Ask is stored once under its own id, named only on its row, held to the
// largest any page takes and to a day's share per person, and is only ever its own person's.

const NOW = new Date("2026-10-15T15:00:00Z");
let db: Db;
let dir: string;

beforeEach(() => {
  db = openDb(":memory:");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-files-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const store = (actor_id: string, name: string, bytes: Buffer | string, now = NOW) => storeAskFile(db, actor_id, { name, bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) }, { now, dir });
const rowOf = (file_id: string) => db.select().from(ask_files).all().find((r) => r.file_id === file_id)!;

/** Rows as if `actor_id` attached them earlier, with no bytes on disk: only the day's count reads them. */
function attachedEarlier(actor_id: string, files: number, size_bytes: number, at: Date) {
  db.insert(ask_files)
    .values(Array.from({ length: files }, (_, n) => ({ file_id: `${actor_id}-${at.getTime()}-${n}`, actor_id, name: "earlier.pdf", ext: ".pdf", mime: "application/pdf", size_bytes, sha256: "0".repeat(64), stored_path: "nowhere", created_at: at.toISOString() })))
    .run();
}

/** A zip's end record alone, claiming `entries` parts: what a Word file built to unpack past the limits starts as. */
function zipClaiming(entries: number): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries, 8);
  eocd.writeUInt16LE(entries, 10);
  return eocd;
}

describe("storing a file attached in Ask", () => {
  it("stores the bytes under the file's own id, never its name, and keeps the cleaned name, type, size and hash on the row", () => {
    const r = store("wendy.one", "../../etc/Capabilities 2026.PDF", "%PDF-1.7 capabilities");
    if (!r.ok) throw new Error(r.message);
    expect(r.file).toEqual({ file_id: expect.any(String), name: "Capabilities 2026.PDF", size_bytes: 21, type: "PDF" });
    const row = rowOf(r.file.file_id);
    expect(row).toMatchObject({ actor_id: "wendy.one", name: "Capabilities 2026.PDF", ext: ".pdf", mime: "application/pdf", size_bytes: 21, created_at: NOW.toISOString() });
    expect(row.stored_path).toBe(path.join(dir, r.file.file_id, `${r.file.file_id}.pdf`));
    expect(row.sha256).toBe(createHash("sha256").update("%PDF-1.7 capabilities").digest("hex"));
    expect(fs.readFileSync(row.stored_path, "utf8")).toBe("%PDF-1.7 capabilities");
    // Nothing is written anywhere the name points.
    expect(fs.readdirSync(dir)).toEqual([r.file.file_id]);
  });

  it("stores a file whose extension isn't plain letters and digits without one, typed as File", () => {
    const r = store("wendy.one", "notes.t$t", "a note");
    if (!r.ok) throw new Error(r.message);
    expect(r.file.type).toBe("File");
    expect(rowOf(r.file.file_id)).toMatchObject({ ext: "", stored_path: path.join(dir, r.file.file_id, r.file.file_id) });
  });

  it("refuses an empty file, one past the largest any page takes, and an Office file that unpacks past the limits, storing nothing", () => {
    expect(store("wendy.one", "empty.pdf", "")).toEqual({ ok: false, status: 400, message: "That file is empty." });
    expect(store("wendy.one", "huge.pdf", Buffer.alloc(ASK_FILE_LIMITS.bytes + 1))).toEqual({ ok: false, status: 413, message: "That file is 50.0 MB. Ask takes files up to 50 MB." });
    expect(store("wendy.one", "bomb.docx", zipClaiming(6000))).toEqual({ ok: false, status: 400, message: "This file holds 6000 parts, more than the 5000 allowed." });
    expect(store("wendy.one", "bomb.xlsx", zipClaiming(2500))).toEqual({ ok: false, status: 400, message: "This workbook holds 2500 parts, more than the 2000 allowed." });
    expect(db.select().from(ask_files).all()).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("holds each person to a day's files and bytes, counting only their own in the last 24 hours", () => {
    const day = "That is as many files as Ask takes from one person in a day. Add more on the Library or the RFP's Files and checks page.";
    attachedEarlier("wendy.one", ASK_FILE_LIMITS.day_files - 1, 10, new Date(NOW.getTime() - 60_000));
    // Another person's files and a day-old file of hers don't count.
    attachedEarlier("will.two", 10, 10, NOW);
    attachedEarlier("wendy.one", 10, 10, new Date(NOW.getTime() - 24 * 60 * 60 * 1000 - 1));
    expect(store("wendy.one", "fiftieth.pdf", "the fiftieth")).toMatchObject({ ok: true });
    expect(store("wendy.one", "fifty-first.pdf", "one too many")).toEqual({ ok: false, status: 429, message: day });
    expect(store("will.two", "theirs.pdf", "still fine")).toMatchObject({ ok: true });
    // A day later the earlier files have aged out.
    expect(store("wendy.one", "tomorrow.pdf", "a new day", new Date(NOW.getTime() + 24 * 60 * 60 * 1000 + 1))).toMatchObject({ ok: true });

    attachedEarlier("sam.admin", 1, ASK_FILE_LIMITS.day_bytes - 5, NOW);
    expect(store("sam.admin", "fits.txt", "12345")).toMatchObject({ ok: true });
    expect(store("sam.admin", "over.txt", "1")).toEqual({ ok: false, status: 429, message: day });
  });
});

describe("a stored file's name", () => {
  it("is the last part of any path, without characters that hide or reorder text, and never a path itself", () => {
    expect(cleanName("C:\\Users\\nikki\\Desktop\\Addendum 2.docx")).toBe("Addendum 2.docx");
    expect(cleanName("invoice\u202Egpj.exe")).toBe("invoicegpj.exe");
    expect(cleanName("line\nbreak\u2028here\u0000.pdf")).toBe("linebreakhere.pdf");
    expect(cleanName("zero\u200Bwidth\uFEFF and   spaces .pdf")).toBe("zerowidth and spaces .pdf");
    for (const name of ["", "..", ".", "a/..", "\u202E", "  "]) expect(cleanName(name), JSON.stringify(name)).toBe("file");
  });

  it("keeps its last 200 characters, where the extension is", () => {
    const long = `${"x".repeat(300)}.pdf`;
    expect(cleanName(long)).toHaveLength(200);
    expect(cleanName(long).endsWith("x.pdf")).toBe(true);
  });
});

describe("a person's own files", () => {
  it("are found only by their own person, each once and in order; any other id makes the list missing", () => {
    const ids = ["a.pdf", "b.pdf"].map((n) => {
      const r = store("wendy.one", n, n);
      if (!r.ok) throw new Error(r.message);
      return r.file.file_id;
    });
    const theirs = store("will.two", "theirs.pdf", "theirs");
    if (!theirs.ok) throw new Error(theirs.message);

    expect(ownFile(db, "wendy.one", ids[0])?.name).toBe("a.pdf");
    expect(ownFile(db, "will.two", ids[0])).toBeUndefined();
    expect(ownFile(db, "wendy.one", "no-such-file")).toBeUndefined();

    expect(ownFiles(db, "wendy.one", [ids[1], ids[0], ids[1]])?.map((r) => r.name)).toEqual(["b.pdf", "a.pdf"]);
    expect(ownFiles(db, "wendy.one", [ids[0], theirs.file.file_id])).toBeUndefined();
    expect(ownFiles(db, "wendy.one", [ids[0], "no-such-file"])).toBeUndefined();
    expect(ownFiles(db, "wendy.one", [])).toEqual([]);
  });

  it("read back only while their bytes are there and still the size the row says", () => {
    const r = store("wendy.one", "a.pdf", "the bytes");
    if (!r.ok) throw new Error(r.message);
    const row: AskFileRow = rowOf(r.file.file_id);
    expect(fileBytes(row)?.toString()).toBe("the bytes");
    fs.writeFileSync(row.stored_path, "the by");
    expect(fileBytes(row)).toBeNull();
    fs.rmSync(row.stored_path);
    expect(fileBytes(row)).toBeNull();
  });
});
