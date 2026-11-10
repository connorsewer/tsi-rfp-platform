import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { checkZip, DOCX_LIMITS, XLSX_LIMITS } from "@/lib/ingest/zip-guard";
import { safeFileName } from "@/lib/ingest/file-name";
import { DOC_TYPES, SHELF_FOR_TYPE, classifyDocument, extensionOf, type DocType, type DocumentFacts, type Entity } from "@/lib/retrieve/import/document-classify";
import { DOCUMENT_ORIGIN, LIBRARY_FILE_DIR, documentRow, extractDocumentText, markSuperseded, mimeForFile, type StoredFile } from "@/lib/retrieve/import/documents";
import { ensureFts } from "@/lib/retrieve/fts";
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_MB, UPLOAD_TYPES } from "./upload-types";
import { statements, writeRow } from "@/lib/retrieve/import/index";
import { recordEvent } from "@/lib/domain/events";
import { tsiDay } from "@/lib/time/days";
import { refreshAnswerLinks } from "@/lib/library/fact-links";

/**
 * D-097. A document added in the app: a certificate, an insurance form, a resume or bio. It lands
 * on the same shelf, with the same metadata and searchable text, as a file from the SharePoint
 * folder import (retrieve/import/documents.ts), so drafting, required artifacts and key personnel
 * packs find it the same way. What the file is comes from its name, and the person adding it can
 * correct any of it. Adding the newer copy of a document retires the one it replaces.
 */


export interface DocumentUploadInput {
  file_name: string;
  buffer: Buffer;
  actor_id: string;
  /** Each of these overrides what the file name says; blank keeps the reading of the name. */
  title?: string | null;
  doc_type?: string | null;
  entity?: string | null;
  /** ISO date. */
  valid_through?: string | null;
  person?: string | null;
  replaces?: string | null;
  storeDir?: string;
}

export type DocumentUploadResult =
  | { ok: true; id: string; message: string; duplicate?: boolean }
  | { ok: false; message: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDocType = (v: unknown): v is DocType => typeof v === "string" && (DOC_TYPES as readonly string[]).includes(v);

/** What the name says, with the person's corrections laid over it. */
export function uploadFacts(input: Pick<DocumentUploadInput, "file_name" | "title" | "doc_type" | "entity" | "valid_through" | "person">, now: Date): DocumentFacts {
  const read = classifyDocument(input.file_name);
  const title = input.title?.trim() || read.title;
  const doc_type = isDocType(input.doc_type) ? input.doc_type : read.doc_type;
  const entity: Entity = input.entity === "TSI Canada" ? "TSI Canada" : input.entity === "TSI" ? "TSI" : read.entity;
  const valid_through = input.valid_through === "" ? null : input.valid_through && ISO_DATE.test(input.valid_through) ? input.valid_through : read.valid_through;
  const personal = doc_type === "resume" || doc_type === "bio";
  const person = personal ? input.person?.trim() || read.person : null;
  // Re-read the corrected name so the family key (versions of one document) follows the correction.
  const family = classifyDocument(`${title}.pdf`);
  const today = tsiDay(now);
  return {
    ...read,
    title,
    doc_type,
    shelf: SHELF_FOR_TYPE[doc_type],
    entity,
    valid_through,
    person,
    archived: false,
    folder: null,
    // Added today means current today, unless the name carries its own date.
    dated: read.dated ?? (valid_through || read.year ? null : today),
    family_key: `${doc_type}|${entity}|${family.family_key.split("|")[2] ?? ""}`,
  };
}

/**
 * Why the library won't take a file of this name and size, in the page's words, or null when it will.
 * Ask's act checks a file it holds here before its card is made, as this page's own upload does (D-218).
 */
export function libraryFileProblem(file_name: string, size_bytes: number): string | null {
  const ext = extensionOf(safeFileName(file_name));
  if (!(UPLOAD_TYPES as readonly string[]).includes(ext)) return `${ext || "Files without an extension"} cannot go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.`;
  if (!size_bytes) return "That file is empty.";
  if (size_bytes > UPLOAD_MAX_BYTES) return `That file is ${Math.round(size_bytes / 1024 / 1024)} MB. The library takes files up to ${UPLOAD_MAX_MB} MB.`;
  return null;
}

export async function addLibraryDocument(db: Db, input: DocumentUploadInput, now: Date = new Date()): Promise<DocumentUploadResult> {
  const actor = input.actor_id.trim();
  if (!actor) return { ok: false, message: "A person has to add the document." };
  if (!input.file_name.trim()) return { ok: false, message: "Choose a file." };
  const name = safeFileName(input.file_name);
  const ext = extensionOf(name);
  const problem = libraryFileProblem(name, input.buffer.length);
  if (problem) return { ok: false, message: problem };
  try {
    if (ext === ".docx" || ext === ".pptx") checkZip(input.buffer, DOCX_LIMITS, "This file");
    if (ext === ".xlsx") checkZip(input.buffer, XLSX_LIMITS, "This workbook");
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }

  let replaced: typeof content_items.$inferSelect | undefined;
  if (input.replaces) {
    replaced = db.select().from(content_items).where(eq(content_items.content_item_id, input.replaces)).get();
    if (!replaced || replaced.origin !== DOCUMENT_ORIGIN) return { ok: false, message: "The document it replaces is not in the library any more." };
  }

  const sha = createHash("sha256").update(input.buffer).digest("hex");
  const existing = sameFile(db, sha);
  if (existing) return { ok: true, id: existing.id, duplicate: true, message: `This file is already in the library as “${existing.title}”.` };

  const storeDir = input.storeDir ?? LIBRARY_FILE_DIR;
  fs.mkdirSync(storeDir, { recursive: true });
  const stored = `${sha}${ext}`;
  const dest = path.join(storeDir, stored);
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, input.buffer);
  const text = await extractDocumentText(dest);

  let facts = uploadFacts(input, now);
  if (replaced) {
    // The newer copy joins the family of the one it replaces, whatever its name says.
    const m = replaced.metadata as Record<string, unknown>;
    if (typeof m.family_key === "string") facts = { ...facts, family_key: m.family_key };
  }
  const file: StoredFile = {
    name,
    stored,
    sha256: sha,
    size_bytes: input.buffer.length,
    mime: mimeForFile(name),
    relative_path: `uploaded/${name}`,
    modified_at: now.toISOString(),
  };
  const correlation_id = `document-upload-${randomUUID()}`;
  ensureFts(db);
  const st = statements(db);
  const at = now.toISOString();
  const id = writeRow(
    db,
    st,
    documentRow(facts, file, text, now, {
      origin_ref: `uploaded/${sha.slice(0, 12)}/${name}`,
      metadata: { uploaded: { by: actor, at } },
    }),
    null,
    correlation_id,
  );
  recordEvent(db, {
    correlation_id,
    event_type: "content.created",
    actor_type: "user",
    actor_id: actor,
    related_object_type: "content_item",
    related_object_id: id,
    metadata: { source: "document_upload", file_name: name, doc_type: facts.doc_type, shelf: facts.shelf, text_status: text.status, replaces: replaced?.content_item_id ?? null },
  });

  if (replaced) retireReplaced(db, { old: replaced, by: id, actor_id: actor, correlation_id });
  markSuperseded(db);

  const unread = text.status === "text" ? "" : ` ${text.note ?? ""}`;
  return {
    ok: true,
    id,
    message: replaced ? `Added. “${replaced.title}” is marked replaced by it.${unread}` : `Added to ${facts.shelf === "people" ? "People" : "the library"} as unreviewed.${unread}`,
  };
}

/** The library document with these exact bytes, by their sha256, if there is one. */
export function sameFile(db: Db, sha: string): { id: string; title: string } | null {
  for (const r of db
    .select({ id: content_items.content_item_id, title: content_items.title, metadata: content_items.metadata })
    .from(content_items)
    .where(eq(content_items.origin, DOCUMENT_ORIGIN))
    .all()) {
    const file = (r.metadata as { file?: { sha256?: unknown } }).file;
    if (file?.sha256 === sha) return { id: r.id, title: r.title };
  }
  return null;
}

/**
 * A person said this file replaces that one. The old one points at the new one and, unless it
 * was already retired, reads as replaced. `replaced_in_app` keeps the folder import's version
 * rule (markSuperseded) from undoing a person's call when the two carry no comparable dates.
 */
function retireReplaced(db: Db, input: { old: typeof content_items.$inferSelect; by: string; actor_id: string; correlation_id: string }) {
  const meta = { ...(input.old.metadata as Record<string, unknown>), superseded_by: input.by, replaced_in_app: { by: input.actor_id, at: new Date().toISOString() } };
  const retire = input.old.trust_status !== "archived" && input.old.trust_status !== "superseded";
  db.update(content_items)
    .set({ metadata: meta, ...(retire ? { trust_status: "superseded" as const } : {}) })
    .where(eq(content_items.content_item_id, input.old.content_item_id))
    .run();
  if (retire) refreshAnswerLinks(db, [input.old.content_item_id]);
  if (retire) {
    recordEvent(db, {
      correlation_id: input.correlation_id,
      event_type: "content.trust_status_changed",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: input.old.trust_status,
      new_state: "superseded",
      reason: "Replaced by a newer copy added in the app.",
      related_object_type: "content_item",
      related_object_id: input.old.content_item_id,
      metadata: { superseded_by: input.by, before: { trust_status: input.old.trust_status } },
    });
  }
}
