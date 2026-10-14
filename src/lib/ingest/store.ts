import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import * as E from "@/lib/domain/enums";
import { pathInside, safeFileName } from "./file-name";
import { recordEvent } from "@/lib/domain/events";
import { isBackground } from "./file-roles";

export interface AddPackageItemFile {
  /** Provide one of `path` or `buffer`. */
  path?: string;
  buffer?: Buffer;
  original_filename: string;
  source_type: (typeof E.PACKAGE_SOURCE_TYPE)[number];
  captured_by: string;
  /** Read for requirements (true) or not (false), as the person chose; unset lets the app decide by type. */
  requirements_source?: boolean | null;
  /** Background, not part of the RFP: it replaces and is replaced only by other background files of its name. */
  background?: boolean;
}

export type PackageItemRow = typeof package_items.$inferSelect;

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".zip": "application/zip",
};

function mimeFor(filename: string): string {
  return MIME_BY_EXT[path.extname(filename).toLowerCase()] ?? "application/octet-stream";
}

/** "RFP-26-26 Appendix E - Response.xlsx" -> "RFP-26-26 Appendix E - Response". Cosmetic only; `original_filename` stays verbatim. */
function normalizeDisplayName(originalFilename: string): string {
  const base = originalFilename.replace(/\.[^./]+$/, "");
  const cleaned = base.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || originalFilename;
}

/** Streams the file to disk while hashing it, so a large PDF is never fully buffered in memory. */
async function copyAndHash(src: Pick<AddPackageItemFile, "path" | "buffer">, destPath: string): Promise<{ checksum: string; size_bytes: number }> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const hash = crypto.createHash("sha256");
  if (src.buffer) {
    fs.writeFileSync(destPath, src.buffer);
    hash.update(src.buffer);
    return { checksum: hash.digest("hex"), size_bytes: src.buffer.length };
  }
  if (!src.path) throw new Error("addPackageItems: each file needs a `path` or a `buffer`");
  await new Promise<void>((resolve, reject) => {
    const read = fs.createReadStream(src.path!);
    const write = fs.createWriteStream(destPath);
    read.on("data", (chunk) => hash.update(chunk));
    read.on("error", reject);
    write.on("error", reject);
    write.on("finish", () => resolve());
    read.pipe(write);
  });
  return { checksum: hash.digest("hex"), size_bytes: fs.statSync(destPath).size };
}

/**
 * WO-ingest step 1. Copies each file to `data/packages/<rfp_id>/<package_item_id>/<original_filename>`
 * (bytes preserved exactly, name never changed — BR-007), inserts a `package_items`
 * row, and appends a `package_item.captured` workflow event per file.
 *
 * Nothing is ever deleted: a duplicate checksum keeps both rows. When the filename
 * matches a file already in this RFP (a revised addendum, or the same bytes sent
 * twice), the new row's `supersedes_package_item_id` points at the most recently
 * captured file of that name and a `package_item.superseded` event is logged, with
 * `identical_bytes` saying which of the two it was.
 *
 * `opts.metadata` rides on every `package_item.captured` event (for example the note a
 * person gave when adding files to an RFP that already exists).
 */
export async function addPackageItems(
  db: Db,
  rfp_id: string,
  files: AddPackageItemFile[],
  opts: { correlation_id: string; actor_type?: (typeof E.ACTOR_TYPE)[number]; metadata?: Record<string, unknown> },
): Promise<PackageItemRow[]> {
  const actor_type = opts.actor_type ?? "user";
  const inserted: PackageItemRow[] = [];

  for (const given of files) {
    const file = { ...given, original_filename: safeFileName(given.original_filename) };
    const package_item_id = crypto.randomUUID();
    const destPath = pathInside(path.join("data", "packages", rfp_id, package_item_id), file.original_filename);
    const { checksum, size_bytes } = await copyAndHash(file, destPath);
    const mime_type = mimeFor(file.original_filename);

    // Earlier files of the same name in this RFP, read before this row exists.
    const sameName = db
      .select()
      .from(package_items)
      .where(and(eq(package_items.rfp_id, rfp_id), eq(package_items.original_filename, file.original_filename)))
      .all()
      .filter((m) => isBackground(m) === !!file.background);

    // A revised copy keeps the choice a person made for the copy it replaces, unless this one says.
    const replacedHere = new Set(sameName.map((m) => m.supersedes_package_item_id).filter(Boolean));
    const head = sameName.filter((m) => !replacedHere.has(m.package_item_id)).sort((a, b) => (b.downloaded_or_captured_at ?? "").localeCompare(a.downloaded_or_captured_at ?? ""))[0];
    const requirements_source = given.requirements_source ?? head?.requirements_source ?? null;

    const row = db
      .insert(package_items)
      .values({
        package_item_id,
        requirements_source,
        rfp_id,
        source_type: file.source_type,
        original_filename: file.original_filename,
        normalized_display_name: normalizeDisplayName(file.original_filename),
        mime_type,
        checksum,
        captured_by: file.captured_by,
        storage_reference: destPath,
        size_bytes,
      })
      .returning()
      .get();

    recordEvent(db, {
      correlation_id: opts.correlation_id,
      rfp_id,
      event_type: "package_item.captured",
      actor_type,
      actor_id: file.captured_by,
      related_object_type: "package_item",
      related_object_id: package_item_id,
      metadata: { ...opts.metadata, original_filename: file.original_filename, checksum, size_bytes, ...(given.requirements_source != null ? { requirements_source: given.requirements_source } : {}), ...(given.background ? { background: true } : {}) },
    });

    // The head of the chain: the one no later file of that name already supersedes. Capture
    // times can tie inside a millisecond, so the chain decides and the clock only breaks ties.
    const replaced = new Set(sameName.map((m) => m.supersedes_package_item_id).filter(Boolean));
    const sameNameMatch = sameName
      .filter((m) => !replaced.has(m.package_item_id))
      .sort((a, b) => (b.downloaded_or_captured_at ?? "").localeCompare(a.downloaded_or_captured_at ?? ""))[0];

    if (sameNameMatch) {
      db.update(package_items)
        .set({ supersedes_package_item_id: sameNameMatch.package_item_id })
        .where(eq(package_items.package_item_id, package_item_id))
        .run();
      row.supersedes_package_item_id = sameNameMatch.package_item_id;
      recordEvent(db, {
        correlation_id: opts.correlation_id,
        rfp_id,
        event_type: "package_item.superseded",
        actor_type,
        actor_id: file.captured_by,
        related_object_type: "package_item",
        related_object_id: package_item_id,
        metadata: {
          supersedes_package_item_id: sameNameMatch.package_item_id,
          original_filename: file.original_filename,
          identical_bytes: sameNameMatch.checksum === checksum,
        },
      });
    }

    inserted.push(row);
  }

  return inserted;
}
