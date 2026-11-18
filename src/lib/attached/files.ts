import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ask_files } from "@/lib/domain/schema";
import { FILES_PER_MESSAGE } from "@/lib/ask/file-part";
import { formatBytes, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import { checkZip, DOCX_LIMITS, XLSX_LIMITS } from "@/lib/ingest/zip-guard";
import { extensionOf } from "@/lib/retrieve/import/document-classify";
import { mimeForFile } from "@/lib/retrieve/import/documents";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-218. Files a person attaches in Ask. The composer sends each one on its own to
 * `POST /api/ask/files`, which stores it here once, under its own id, and the message carries only the
 * ids. A file stays its person's: only they can name it in a message or an act, and anyone else's
 * id reads as missing. Ask never reads a file's words; an act its person presses on a card puts it
 * in the library or a package, and that act holds it to the page's own limits. Files are never deleted.
 *
 * The name a file came with is kept only on its row, cleaned, and never makes a path: the bytes are
 * at `data/ask/<file_id>/<file_id><ext>`. The model reads the name as text from outside TSI.
 */

export const ASK_FILE_DIR = path.join("data", "ask");

export const ASK_FILE_LIMITS = {
  /** Files on one message. */
  message: FILES_PER_MESSAGE,
  /** One file: the most any page that takes a file from Ask takes (Files and checks, Intake). */
  bytes: UPLOAD_LIMIT_BYTES,
  /** One person's files in a day. A day of real work is a handful; these stop a loop or a script. */
  day_files: 50,
  day_bytes: 500 * 1024 * 1024,
} as const;


export type AskFileRow = typeof ask_files.$inferSelect;

/** A file as the composer's chip and a message's bubble show it. */
export interface AskFileView {
  file_id: string;
  name: string;
  size_bytes: number;
  /** "PDF", "DOCX", or "File" for a name without an extension. */
  type: string;
}

// Control characters, bidi marks and overrides, line and paragraph separators, and the byte-order mark.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A name as it is kept: the last part of any path, without characters that hide or reorder text, at most 200 characters (the end kept, where the extension is). */
export function cleanName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const clean = base.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
  const kept = clean.length > 200 ? clean.slice(-200).trim() : clean;
  return !kept || kept === "." || kept === ".." ? "file" : kept;
}

/** The extension a stored file takes: letters and digits only, else none. */
const storedExt = (name: string) => {
  const ext = extensionOf(name);
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "";
};

export const typeOf = (ext: string) => (ext ? ext.slice(1).toUpperCase() : "File");

export const viewOf = (row: Pick<AskFileRow, "file_id" | "name" | "size_bytes" | "ext">): AskFileView => ({ file_id: row.file_id, name: row.name, size_bytes: row.size_bytes, type: typeOf(row.ext) });

export type StoreResult = { ok: true; file: AskFileView } | { ok: false; status: 400 | 413 | 429; message: string };

/** What one person attached in the last day: how many files, and their bytes. */
export function attachedToday(db: Db, actor_id: string, now: Date): { files: number; bytes: number } {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const row = db
    .select({ files: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${ask_files.size_bytes}), 0)` })
    .from(ask_files)
    .where(and(eq(ask_files.actor_id, actor_id), gte(ask_files.created_at, since)))
    .get();
  return { files: row?.files ?? 0, bytes: row?.bytes ?? 0 };
}

/**
 * Stores one file for `actor_id`. Refused, in words the chip shows: an empty file, one over the
 * largest any page takes, a Word, PowerPoint or Excel file that unpacks past the library's limits,
 * and a file past the person's day.
 */
export function storeAskFile(db: Db, actor_id: string, file: { name: string; bytes: Buffer }, opts: { now?: Date; dir?: string } = {}): StoreResult {
  const now = opts.now ?? new Date();
  const name = cleanName(file.name);
  const size = file.bytes.length;
  if (!size) return { ok: false, status: 400, message: "That file is empty." };
  if (size > ASK_FILE_LIMITS.bytes) return { ok: false, status: 413, message: `That file is ${formatBytes(size)}. Ask takes files up to ${UPLOAD_LIMIT_MB} MB.` };
  const day = attachedToday(db, actor_id, now);
  if (day.files + 1 > ASK_FILE_LIMITS.day_files || day.bytes + size > ASK_FILE_LIMITS.day_bytes)
    return { ok: false, status: 429, message: "That is as many files as Ask takes from one person in a day. Add more on the Library or the RFP's Files and checks page." };
  const ext = storedExt(name);
  try {
    if (ext === ".docx" || ext === ".pptx") checkZip(file.bytes, DOCX_LIMITS, "This file");
    if (ext === ".xlsx") checkZip(file.bytes, XLSX_LIMITS, "This workbook");
  } catch (err) {
    return { ok: false, status: 400, message: (err as Error).message };
  }

  const file_id = randomUUID();
  const dir = path.join(opts.dir ?? ASK_FILE_DIR, file_id);
  const stored_path = path.join(dir, `${file_id}${ext}`);
  fs.mkdirSync(dir, { recursive: true });
  // The bytes land before the row, so a row never names a file that isn't there.
  fs.writeFileSync(stored_path, file.bytes, { flag: "wx" });
  const row = {
    file_id,
    actor_id,
    name,
    ext,
    mime: mimeForFile(name),
    size_bytes: size,
    sha256: createHash("sha256").update(file.bytes).digest("hex"),
    stored_path,
    created_at: now.toISOString(),
  };
  db.insert(ask_files).values(row).run();
  return { ok: true, file: viewOf(row) };
}

/** The person's own file by its id; undefined for another person's, or one that isn't there. */
export function ownFile(db: Db, actor_id: string, file_id: string): AskFileRow | undefined {
  const row = db.select().from(ask_files).where(eq(ask_files.file_id, file_id)).get();
  return row && row.actor_id === actor_id ? row : undefined;
}

/** The person's own files by id, each once, in the order asked; undefined when any isn't theirs. */
export function ownFiles(db: Db, actor_id: string, file_ids: readonly string[]): AskFileRow[] | undefined {
  const ids = [...new Set(file_ids)];
  if (!ids.length) return [];
  const rows = db.select().from(ask_files).where(inArray(ask_files.file_id, ids)).all();
  const byId = new Map(rows.filter((r) => r.actor_id === actor_id).map((r) => [r.file_id, r] as const));
  const out = ids.map((id) => byId.get(id));
  return out.every((r): r is AskFileRow => !!r) ? out : undefined;
}

/** A stored file's bytes, or null when they are gone or no longer the size the row says. */
export function fileBytes(row: Pick<AskFileRow, "stored_path" | "size_bytes">): Buffer | null {
  try {
    const bytes = fs.readFileSync(row.stored_path);
    return bytes.length === row.size_bytes ? bytes : null;
  } catch {
    return null;
  }
}

