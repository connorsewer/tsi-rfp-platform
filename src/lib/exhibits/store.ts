import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { exhibit_versions } from "@/lib/domain/schema";
import { cleanName } from "@/lib/attached/files";
import { formatBytes, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import { checkZip, DOCX_LIMITS, XLSX_LIMITS } from "@/lib/ingest/zip-guard";
import { extensionOf } from "@/lib/retrieve/import/document-classify";
import { mimeForFile } from "@/lib/retrieve/import/documents";
import { queuePictureRead } from "@/lib/media/picture-job";

/**
 * D-222. An exhibit's files. Each version is stored once, under its own id, at
 * `data/exhibits/<rfp_id>/<exhibit_id>/<version_id><ext>`; the name it came with is kept only on its row,
 * cleaned, and never makes a path. Nothing here deletes a file.
 */

export const EXHIBIT_DIR = path.join("data", "exhibits");

/** What a response can carry as an exhibit: documents, workbooks, slides and pictures. */
export const EXHIBIT_TYPES = [".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".png", ".jpg", ".jpeg", ".csv", ".txt"] as const;

/** Shown in the page's file picker, so a pick that would be refused never gets chosen. */
export const EXHIBIT_ACCEPT = EXHIBIT_TYPES.join(",");

export type ExhibitVersionRow = typeof exhibit_versions.$inferSelect;

/** D-234: one picture takes at most this much; a bigger one is almost always a photo straight off a camera. */
export const PICTURE_LIMIT_MB = 25;
const PICTURE_TYPES = [".png", ".jpg", ".jpeg"];

/** Why an exhibit can't take a file of this name and size, in the page's words, or null when it can. */
export function exhibitFileProblem(file_name: string, size_bytes: number): string | null {
  const ext = extensionOf(cleanName(file_name));
  if (!(EXHIBIT_TYPES as readonly string[]).includes(ext)) return `${ext || "A file without an extension"} cannot be an exhibit. Add a PDF, Word, Excel, PowerPoint, image or text file.`;
  if (!size_bytes) return "That file is empty.";
  if (PICTURE_TYPES.includes(ext) && size_bytes > PICTURE_LIMIT_MB * 1024 * 1024) return `That picture is ${formatBytes(size_bytes)}. A picture can be up to ${PICTURE_LIMIT_MB} MB. Save a smaller copy and add that.`;
  if (size_bytes > UPLOAD_LIMIT_BYTES) return `That file is ${formatBytes(size_bytes)}. Exhibits take files up to ${UPLOAD_LIMIT_MB} MB.`;
  return null;
}

export type StoredVersion = { ok: true; version: ExhibitVersionRow } | { ok: false; message: string };

/**
 * Stores one file as version `n` of an exhibit and writes its row. The bytes land before the row, so a
 * row never names a file that isn't there. Refused, in the page's words: a type or size the page
 * doesn't take, and a Word, PowerPoint or Excel file that unpacks past the library's limits.
 */
export function storeVersion(
  db: Db,
  input: { rfp_id: string; exhibit_id: string; n: number; name: string; bytes: Buffer; how: ExhibitVersionRow["how"]; actor_id: string },
  opts: { now?: Date; dir?: string } = {},
): StoredVersion {
  const name = cleanName(input.name);
  const problem = exhibitFileProblem(name, input.bytes.length);
  if (problem) return { ok: false, message: problem };
  const ext = extensionOf(name);
  try {
    if (ext === ".docx" || ext === ".pptx") checkZip(input.bytes, DOCX_LIMITS, "This file");
    if (ext === ".xlsx") checkZip(input.bytes, XLSX_LIMITS, "This workbook");
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  const version_id = randomUUID();
  const dir = path.join(opts.dir ?? EXHIBIT_DIR, input.rfp_id, input.exhibit_id);
  const stored_path = path.join(dir, `${version_id}${ext}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(stored_path, input.bytes, { flag: "wx" });
  const version: ExhibitVersionRow = {
    version_id,
    exhibit_id: input.exhibit_id,
    n: input.n,
    name,
    ext,
    mime: mimeForFile(name),
    size_bytes: input.bytes.length,
    sha256: createHash("sha256").update(input.bytes).digest("hex"),
    stored_path,
    how: input.how,
    added_by: input.actor_id,
    added_at: (opts.now ?? new Date()).toISOString(),
  };
  db.insert(exhibit_versions).values(version).run();
  // D-234: a new picture is read in the background, once per picture (PICTURE_READ=on).
  queuePictureRead(db, version, input.rfp_id);
  return { ok: true, version };
}

/** A version's bytes, or null when they are gone or no longer the size the row says. */
export function versionBytes(row: Pick<ExhibitVersionRow, "stored_path" | "size_bytes">): Buffer | null {
  try {
    const bytes = fs.readFileSync(row.stored_path);
    return bytes.length === row.size_bytes ? bytes : null;
  } catch {
    return null;
  }
}
