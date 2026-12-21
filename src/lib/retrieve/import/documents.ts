import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { extractPdfText } from "@/lib/ingest/text/pdf";
import { extractDocxText, type DocxChunk } from "@/lib/ingest/text/docx";
import { tableMd } from "@/lib/text/rich";
import { extractXlsxText } from "@/lib/ingest/text/xlsx";
import { SHELVES, type Shelf } from "@/lib/library/shelves";
import { domainTagsFor } from "../domains";
import { ensureFts, rawClient } from "../fts";
import { DOC_TYPE_LABELS, classifyDocument, extensionOf, topicsForDocType, versionDate, type DocumentFacts } from "./document-classify";
import { importSmeRoster, statements, writeRow } from "./index";
import { moveTrustStatus } from "@/lib/domain/trust";
import { recordEvent } from "@/lib/domain/events";
import { tsiDay } from "@/lib/time/days";
import { recheckDueIso } from "@/lib/library/recheck-day";

/**
 * The document shelf: every file in a synced SharePoint folder (Joana's cleanup of the N drive)
 * becomes one `attachment` content item. What a file is comes from its folder and filename
 * (document-classify.ts); its text comes from the same PDF, Word and Excel readers the RFP
 * package uses, so drafts can cite a SOC report the way they cite an answer. No model calls.
 *
 * The file itself is copied to `data/library/<sha256><ext>`, so the hosted copy can serve it
 * and a renamed or moved file keeps its item (matched by content hash). Idempotent: a rerun
 * updates in place and never touches a trust status a person set.
 */

export const DOCUMENT_ORIGIN = "document_library";
export const LIBRARY_FILE_DIR = path.join("data", "library");

/** Stored bodies stay under this; FTS still sees the capped text, which is plenty for a certificate. */
const MAX_BODY_CHARS = 400_000;
/** Statuses only a machine sets on a document; a document in any other status was touched by a person. */
const MACHINE_TRUST = new Set(["imported_unreviewed", "stale", "archived", "superseded"]);
const SKIP_NAMES = /^(\.|~\$)|^(thumbs\.db|desktop\.ini|icon\r?)$/i;

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".zip": "application/zip",
  ".msg": "application/vnd.ms-outlook",
};

export function mimeForFile(name: string): string {
  return MIME_BY_EXT[extensionOf(name)] ?? "application/octet-stream";
}

export interface StoredFile {
  name: string;
  /** Path under data/library. */
  stored: string;
  sha256: string;
  size_bytes: number;
  mime: string;
  relative_path: string;
  modified_at: string;
}

export type TextStatus = "text" | "no_text" | "unsupported" | "unreadable";

export interface DocumentImportReport {
  root: string;
  files_seen: number;
  added: number;
  updated: number;
  by_shelf: Record<Shelf, number>;
  archived: number;
  /** Past the valid-through date in its filename. */
  expired: string[];
  /** Dated 2 or more years back and not in Archive: Nikki's rule is to archive 2024 and older. */
  looks_old: string[];
  superseded: Array<{ file: string; by: string }>;
  no_text: string[];
  unreadable: Array<{ file: string; reason: string }>;
  /** Same bytes as another file in this run: only the first one is kept. */
  duplicates: Array<{ file: string; same_as: string }>;
  /** Files imported on an earlier run that aren't in the folder any more. Left as they are. */
  missing: string[];
  sme_lists: Array<{ file: string; people_added: number; owners_added: number; owners_ended: number; warnings: string[] }>;
  skipped: string[];
}

export interface DocumentImportOptions {
  /** The synced SharePoint folder (or any folder laid out the same way). */
  root: string;
  /** Where file copies go. Default `data/library`. */
  storeDir?: string;
  correlation_id?: string;
  now?: Date;
  onProgress?: (message: string) => void;
}

/** An Archive folder (the classifier's rule) is read after its siblings. */
const ARCHIVE_FOLDER = /\barchived?\b|\barchives\b/i;

function* walk(dir: string, root: string, skipped: string[]): Generator<string> {
  // Current files come first: when Archive holds the same bytes, the twin rule below keeps the
  // first path it saw, and that must be the live copy, not the archived one.
  const archiveLast = (e: fs.Dirent) => (e.isDirectory() && ARCHIVE_FOLDER.test(e.name) ? 1 : 0);
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => archiveLast(a) - archiveLast(b) || a.name.localeCompare(b.name));
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (SKIP_NAMES.test(e.name)) {
      if (!e.name.startsWith(".")) skipped.push(rel);
      continue;
    }
    if (e.isDirectory()) yield* walk(abs, root, skipped);
    else if (e.isFile()) yield abs;
  }
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export interface ExtractedDocText {
  status: TextStatus;
  text: string;
  note: string | null;
  page_count: number | null;
}

/** D-638: a Word table as a stored table (D-278); one row is not a stored table, so it keeps the reader's line. */
function docxChunkText(chunk: DocxChunk): string {
  return chunk.table && chunk.table.rows.length >= 2 ? tableMd(chunk.table) : chunk.text;
}

/** Text of a stored file, or why there is none. Never throws. */
export async function extractDocumentText(file: string): Promise<ExtractedDocText> {
  const ext = extensionOf(file);
  try {
    let text: string;
    let page_count: number | null = null;
    if (ext === ".pdf") {
      const r = await extractPdfText(file);
      text = r.chunks.map((c) => c.text).join("\n\n");
      page_count = r.page_count;
    } else if (ext === ".docx") text = (await extractDocxText(file, { cells: true })).chunks.map(docxChunkText).join("\n\n");
    else if (ext === ".xlsx") text = (await extractXlsxText(file)).chunks.map((c) => c.text).join("\n\n");
    else if (ext === ".txt" || ext === ".csv" || ext === ".md") text = fs.readFileSync(file, "utf8");
    else return { status: "unsupported", text: "", note: `${ext || "This file type"} is not searchable; the file is stored and can be opened.`, page_count: null };
    text = text.replace(/\u0000/g, "").trim();
    if (!text) return { status: "no_text", text: "", note: "No searchable text. It is probably a scan.", page_count };
    return { status: "text", text, note: null, page_count };
  } catch (err) {
    const e = err as Error;
    const reason = e?.name === "PasswordException" || /password/i.test(e?.message ?? "") ? "It is password-protected." : `It could not be read (${(e?.message ?? String(err)).slice(0, 120)}).`;
    return { status: "unreadable", text: "", note: reason, page_count: null };
  }
}

function trustFor(facts: DocumentFacts, now: Date): "archived" | "stale" | "imported_unreviewed" {
  if (facts.archived) return "archived";
  if (facts.valid_through && facts.valid_through < tsiDay(now)) return "stale";
  return "imported_unreviewed";
}

/**
 * The content row for one stored document: shared by the folder import and an upload in the app
 * (library/document-upload.ts), so a file reads the same whichever way it arrived.
 */
export function documentRow(
  facts: DocumentFacts,
  file: StoredFile,
  text: ExtractedDocText,
  now: Date,
  extra: { looks_old?: boolean; origin_ref?: string; metadata?: Record<string, unknown> } = {},
): Parameters<typeof writeRow>[2] {
  const label = DOC_TYPE_LABELS[facts.doc_type];
  const body = text.text
    ? text.text.slice(0, MAX_BODY_CHARS)
    : `${facts.title}\n\n${label} for ${facts.entity}, saved as ${file.name}. ${text.note ?? ""}`.trim();
  return {
    title: facts.title,
    content_type: "attachment",
    body,
    trust_status: trustFor(facts, now),
    line_of_business_tags: facts.entity === "TSI Canada" ? ["TSI_CANADA"] : ["OTHER"],
    domain_tags: [...new Set([...topicsForDocType(facts.doc_type), ...domainTagsFor("", facts.title)])],
    origin: DOCUMENT_ORIGIN,
    origin_ref: extra.origin_ref ?? file.relative_path,
    usage_count: null,
    last_used_at: null,
    last_reviewed_at: null,
    next_review_due_at: recheckDueIso(facts.valid_through ?? (facts.year ? `${facts.year}-12-31` : null)),
    metadata: {
      shelf: facts.shelf,
      doc_type: facts.doc_type,
      doc_type_label: label,
      entity: facts.entity,
      valid_through: facts.valid_through,
      dated: facts.dated,
      year: facts.year,
      person: facts.person,
      folder: facts.folder,
      family_key: facts.family_key,
      superseded_by: null,
      looks_old: extra.looks_old ?? false,
      review_due_basis: facts.valid_through ? "valid-through date in the filename" : facts.year ? "end of the year in the filename" : null,
      text_status: text.status,
      text_note: text.note,
      page_count: text.page_count,
      file,
      ...extra.metadata,
    },
    tag_text: [label, facts.entity, facts.person, facts.folder, facts.shelf].filter(Boolean).join(" "),
  };
}

export async function importDocuments(db: Db, opts: DocumentImportOptions): Promise<DocumentImportReport> {
  const root = path.resolve(opts.root);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`No folder at ${root}.`);
  const storeDir = opts.storeDir ?? LIBRARY_FILE_DIR;
  const now = opts.now ?? new Date();
  const say = (m: string) => opts.onProgress?.(m);
  const correlation_id = opts.correlation_id ?? randomUUID();
  ensureFts(db);
  fs.mkdirSync(storeDir, { recursive: true });
  const st = statements(db);
  const client = rawClient(db);
  const bySha = client.prepare(
    `SELECT content_item_id, origin_ref FROM content_items WHERE origin = '${DOCUMENT_ORIGIN}' AND json_extract(metadata, '$.file.sha256') = ?`,
  );
  const setRef = client.prepare(`UPDATE content_items SET origin_ref = ? WHERE content_item_id = ?`);
  const trustOf = client.prepare(`SELECT trust_status FROM content_items WHERE content_item_id = ?`);
  const keptValidThrough = client.prepare(
    `SELECT json_extract(metadata, '$.set_in_app.valid_through') AS "set", json_extract(metadata, '$.valid_through') AS valid_through FROM content_items WHERE content_item_id = ?`,
  );

  const report: DocumentImportReport = {
    root,
    files_seen: 0,
    added: 0,
    updated: 0,
    by_shelf: Object.fromEntries(SHELVES.map((s) => [s, 0])) as Record<Shelf, number>,
    archived: 0,
    expired: [],
    looks_old: [],
    superseded: [],
    no_text: [],
    unreadable: [],
    duplicates: [],
    missing: [],
    sme_lists: [],
    skipped: [],
  };
  const seenIds = new Map<string, string>(); // content_item_id -> relative path
  const oldYear = now.getUTCFullYear() - 2;

  for (const abs of walk(root, root, report.skipped)) {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    report.files_seen++;
    const facts = classifyDocument(rel);
    const stat = fs.statSync(abs);
    const sha = await sha256File(abs);

    const byRef = st.findByOrigin.get(DOCUMENT_ORIGIN, rel) as { content_item_id: string } | undefined;
    const sameBytes = bySha.all(sha) as Array<{ content_item_id: string; origin_ref: string }>;
    const twin = sameBytes.find((r) => seenIds.has(r.content_item_id));
    // A copy someone added in the app carries their corrections (D-097); the folder's copy doesn't overwrite it.
    const uploaded = sameBytes.find((r) => r.origin_ref?.startsWith("uploaded/"));
    if (uploaded && !byRef) {
      report.duplicates.push({ file: rel, same_as: uploaded.origin_ref });
      continue;
    }
    if (twin && !byRef) {
      report.duplicates.push({ file: rel, same_as: seenIds.get(twin.content_item_id)! });
      continue;
    }
    // A moved or renamed file keeps its item; a file in two places is kept once.
    const existingId = byRef?.content_item_id ?? sameBytes.find((r) => !seenIds.has(r.content_item_id))?.content_item_id ?? null;
    if (existingId && !byRef) setRef.run(rel, existingId);

    const ext = extensionOf(rel);
    const stored = `${sha}${ext}`;
    const dest = path.join(storeDir, stored);
    if (!fs.existsSync(dest)) fs.copyFileSync(abs, dest);
    const text = await extractDocumentText(dest);
    if (text.status === "no_text") report.no_text.push(rel);
    if (text.status === "unreadable") report.unreadable.push({ file: rel, reason: text.note ?? "" });

    const file: StoredFile = {
      name: path.basename(rel),
      stored,
      sha256: sha,
      size_bytes: stat.size,
      mime: mimeForFile(rel),
      relative_path: rel,
      modified_at: stat.mtime.toISOString(),
    };
    const looksOld = !facts.archived && facts.year !== null && facts.year <= oldYear;
    // D-213: a valid-through date a person set on the page is the one the file follows.
    const kept = existingId ? (keptValidThrough.get(existingId) as { set: string | null; valid_through: string | null } | undefined) : undefined;
    const trust = trustFor(kept?.set ? { ...facts, valid_through: kept.valid_through } : facts, now);
    const id = writeRow(db, st, documentRow(facts, file, text, now, { looks_old: looksOld }), existingId, correlation_id);
    // A person's trust decision stands; a status the importer set follows the file (moved to Archive, expired).
    if (existingId) {
      report.updated++;
      const current = (trustOf.get(id) as { trust_status: string }).trust_status;
      // D-613: through the one trust mover, so the verification history has every change.
      if (MACHINE_TRUST.has(current) && current !== trust)
        moveTrustStatus(db, { content_item_id: id, to: trust, actor_id: "retrieve.importDocuments", actor_type: "system", note: "The file in the folder says so now (moved to Archive, or past its valid-through date).", correlation_id });
    } else report.added++;
    seenIds.set(id, rel);
    report.by_shelf[facts.shelf]++;
    if (facts.archived) report.archived++;
    if (trust === "stale") report.expired.push(rel);
    if (looksOld) report.looks_old.push(rel);

    if (facts.doc_type === "sme_list" && [".xlsx", ".csv"].includes(ext)) {
      say(`sme list: ${rel}`);
      try {
        const r = await importSmeRoster(db, abs, now);
        report.sme_lists.push({ file: rel, people_added: r.people_added, owners_added: r.owners_added, owners_ended: r.owners_ended, warnings: r.roster.warnings });
      } catch (err) {
        report.unreadable.push({ file: rel, reason: `The expert list could not be read (${(err as Error).message.slice(0, 120)}).` });
      }
    }
    if (report.files_seen % 25 === 0) say(`documents: ${report.files_seen} files`);
  }

  report.superseded = markSuperseded(db, { actor_id: "retrieve.importDocuments", actor_type: "system", correlation_id });
  const all = client.prepare(`SELECT content_item_id, origin_ref FROM content_items WHERE origin = '${DOCUMENT_ORIGIN}'`).all() as Array<{ content_item_id: string; origin_ref: string }>;
  // Files added in the app were never in the folder, so they aren't missing from it.
  report.missing = all.filter((r) => !seenIds.has(r.content_item_id) && !r.origin_ref?.startsWith("uploaded/")).map((r) => r.origin_ref);

  recordEvent(db, {
    correlation_id,
    event_type: "content.import_completed",
    actor_type: "system",
    actor_id: "retrieve.importDocuments",
    metadata: {
      source: DOCUMENT_ORIGIN,
      files_seen: report.files_seen,
      added: report.added,
      updated: report.updated,
      by_shelf: report.by_shelf,
      archived: report.archived,
      expired: report.expired.length,
      superseded: report.superseded.length,
      no_text: report.no_text.length,
      unreadable: report.unreadable.length,
      missing: report.missing.length,
    },
  });
  say("documents: done");
  return report;
}

/**
 * Versions of one document (same type, entity and name once dates are dropped): the newest is
 * current, each older one points at it and, unless a person already decided on it, is marked
 * superseded. Archived files are left out; Joana already retired them.
 */
export function markSuperseded(db: Db, who: { actor_id: string; actor_type: "user" | "system"; correlation_id: string }): Array<{ file: string; by: string }> {
  const client = rawClient(db);
  const rows = client
    .prepare(`SELECT content_item_id AS id, origin_ref AS ref, trust_status AS trust, metadata FROM content_items WHERE origin = '${DOCUMENT_ORIGIN}'`)
    .all() as Array<{ id: string; ref: string; trust: string; metadata: string }>;
  const setMeta = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  const families = new Map<string, Array<{ id: string; ref: string; trust: string; meta: Record<string, unknown>; when: string }>>();
  for (const r of rows) {
    const meta = JSON.parse(r.metadata) as Record<string, unknown>;
    // A person who replaced a file in the app already decided which copy is current (D-097).
    if (r.trust === "archived" || typeof meta.family_key !== "string" || meta.replaced_in_app) continue;
    const when = versionDate({ valid_through: (meta.valid_through as string) ?? null, dated: (meta.dated as string) ?? null, year: (meta.year as number) ?? null });
    const list = families.get(meta.family_key) ?? [];
    list.push({ id: r.id, ref: r.ref, trust: r.trust, meta, when });
    families.set(meta.family_key, list);
  }
  const out: Array<{ file: string; by: string }> = [];
  for (const list of families.values()) {
    list.sort((a, b) => b.when.localeCompare(a.when));
    const [newest] = list;
    for (const v of list) {
      const older = v !== newest && !!v.when && !!newest.when && v.when < newest.when;
      const by = older ? newest.id : null;
      if ((v.meta.superseded_by ?? null) !== by) setMeta.run(JSON.stringify({ ...v.meta, superseded_by: by }), v.id);
      if (older) {
        out.push({ file: v.ref, by: newest.ref });
        // D-613: through the one trust mover, so the verification history has every change.
        if (v.trust === "imported_unreviewed" || v.trust === "stale") moveTrustStatus(db, { content_item_id: v.id, to: "superseded", note: `A newer copy, ${newest.ref}, replaces it.`, ...who });
      } else if (v.trust === "superseded" && v.meta.superseded_by) {
        const to = v.meta.valid_through && (v.meta.valid_through as string) < tsiDay() ? "stale" : "imported_unreviewed";
        moveTrustStatus(db, { content_item_id: v.id, to, note: "No newer copy replaces it now.", ...who });
      }
    }
  }
  return out;
}
