import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_chunks, document_passages, document_reads, package_items, workflow_events } from "@/lib/domain/schema";
import { log } from "@/lib/log/logger";
import { sha256Hex } from "@/lib/text/hash";
import { ocrCachePath } from "./ocr";
import { readerForMime } from "./readers";
import { pageTextPassages, PAGE_TEXT_READER } from "./office";
import { emptyScans, type LayoutReader, type Passage, type ScanReport } from "./types";

/** One file's passage read and whether it took everything: the coverage count. */
export interface FileCoverage {
  package_item_id: string;
  status: (typeof document_reads.$inferSelect)["status"];
  reader: string | null;
  message: string | null;
  passage_count: number;
  source_chars: number;
  passage_chars: number;
  page_count: number | null;
  pages_read: number | null;
  pages_without_text: number;
  capped: boolean;
  /** How the file's scanned pages were read (all empty for a file with none). */
  scans: ScanReport;
  /**
   * Every character the reader took is in a passage, every page was read, and nothing was cut off
   * for size. A file whose pages have no text layer can still be complete: there was nothing on
   * them to take, and `pages_without_text` says so. A scan is whole once each of its pages was
   * read off its picture or named as not read: a scan still waiting to be read is not whole.
   */
  complete: boolean;
}

const BATCH = 500;

/**
 * A passage's id: from the file, the layout reader and the words (and which copy of those words it is),
 * so reading an unchanged file again keeps every id, and a later step's links to them hold.
 * Known: a passage whose text repeats takes its copy number from its place among the repeats, so a scanned page's passage
 * inserted before a later copy of the same words shifts that copy's id by one (rare, and the row's citation is re-made by the read after the scan).
 */
/** The layout reader alone: "pdfjs-layout@1+tesseract-…" is the same passages as "pdfjs-layout@1" once the engine has read the scanned pages, so reading them never renames every id. */
export const layoutReaderOf = (reader: string | null | undefined): string => (reader ?? "").split("+")[0];
/**
 * The reader name a passage id hashes. A new version of the PDF cutting rules (D-260) keeps the first
 * version's name here (so does the Excel reader's, D-461), so a passage whose words didn't change keeps its id and the rows people worked on
 * still find it on Read again; only a passage the new rules cut differently gets a new id.
 */
export const idReaderOf = (reader: string | null | undefined): string => {
  const layout = layoutReaderOf(reader);
  if (layout.startsWith("pdfjs-layout@")) return "pdfjs-layout@1";
  // D-461: the Excel reader's second version leaves out what Excel hides; a row it reads the same keeps its id.
  if (layout.startsWith("xlsx-rows@")) return "xlsx-rows@1";
  // D-651: the second version adds each row's place in its table and changes no words.
  if (layout.startsWith("docx-blocks@")) return "docx-blocks@1";
  return layout;
};

function passageId(package_item_id: string, reader: string, text: string, nth: number): string {
  const h = sha256Hex(`${package_item_id}\u0000${reader}\u0000${nth}\u0000${text}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function coverageOf(row: typeof document_reads.$inferSelect, scans: ScanReport = emptyScans()): FileCoverage {
  const complete =
    row.status === "read" && !row.capped && row.passage_chars === row.source_chars && (row.page_count == null || row.pages_read === row.page_count) && scans.pending.length === 0 && !scans.marks_pending?.length;
  return {
    package_item_id: row.package_item_id,
    status: row.status,
    reader: row.reader,
    message: row.message,
    passage_count: row.passage_count,
    source_chars: row.source_chars,
    passage_chars: row.passage_chars,
    page_count: row.page_count,
    pages_read: row.pages_read,
    pages_without_text: row.pages_without_text,
    capped: row.capped,
    scans,
    complete,
  };
}

/** The latest scanned-page report of each file (`package_item.scan_read` events); a file with none reads as having no scans. */
export function scansOf(db: Db, ids: string[]): Map<string, ScanReport> {
  const out = new Map<string, ScanReport>();
  if (!ids.length) return out;
  const rows = db
    .select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "package_item.scan_read"), inArray(workflow_events.related_object_id, ids)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const r of rows) if (r.id && !out.has(r.id)) out.set(r.id, { ...emptyScans(), ...((r.metadata as { scans?: Partial<ScanReport> } | null)?.scans ?? {}) });
  return out;
}

/**
 * Cuts one stored file into passages and records the read. Never throws for the file itself: a
 * reader that stops is recorded as a failed read with its reason, and the file's page text (the
 * chunks extraction reads today) is untouched. Re-reading replaces the file's passages.
 */
export async function readPassages(db: Db, package_item_id: string, opts: { reader?: LayoutReader; /** The engine on a PDF's scanned pages: "run" reads them now (the job); the default uses what it found before. */ ocr?: "run" | "cached" } = {}): Promise<FileCoverage> {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`readPassages: no package_item ${package_item_id}`);
  const reader = opts.reader ?? readerForMime(item.mime_type ?? "", { ocr: opts.ocr ?? "cached", ocrCache: ocrCachePath(item.rfp_id, package_item_id) });
  const base = { package_item_id, rfp_id: item.rfp_id, read_at: new Date().toISOString() };

  let row: typeof document_reads.$inferInsert;
  let passages: Passage[] = [];
  let scans: ScanReport | undefined;
  if (!reader) {
    row = { ...base, status: "unsupported", reader: null, message: `No passage reader takes ${item.mime_type ?? "this file's type"}.` };
  } else {
    try {
      const r = await reader.read(item.storage_reference);
      passages = r.passages;
      scans = r.scans;
      row = {
        ...base,
        status: "read",
        reader: r.reader,
        message: r.left_out ?? null,
        source_chars: r.source_chars,
        passage_chars: passages.reduce((n, p) => n + p.chars, 0),
        passage_count: passages.length,
        page_count: r.page_count,
        pages_read: r.pages_read,
        pages_without_text: r.pages_without_text,
        capped: r.capped,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn("ingest", "passage read failed", { package_item_id, err });
      row = { ...base, status: "failed", reader: reader.name, message };
    }
  }

  const seen = new Map<string, number>();
  const rows = passages.map((p, ordinal) => {
    const nth = seen.get(p.text) ?? 0;
    seen.set(p.text, nth + 1);
    return {
      passage_id: passageId(package_item_id, idReaderOf(row.reader), p.text, nth),
      package_item_id,
      rfp_id: item.rfp_id,
      ordinal,
      shape: p.shape,
      text: p.text,
      label: p.label,
      body_start: p.body_start,
      page: p.page,
      page_end: p.page_end,
      locator: p.locator,
      anchor: p.anchor,
      style: p.style,
      char_count: p.chars,
    };
  });

  db.transaction((tx) => {
    tx.delete(document_passages).where(eq(document_passages.package_item_id, package_item_id)).run();
    for (let k = 0; k < rows.length; k += BATCH) tx.insert(document_passages).values(rows.slice(k, k + BATCH)).run();
    tx.insert(document_reads).values(row).onConflictDoUpdate({ target: document_reads.package_item_id, set: { ...emptyCounts, ...row } }).run();
  });

  // Scanned pages ride on an event, so no table changes: written when this read found scans or the last one did.
  const found = row.status === "read" ? scans : undefined;
  if (found && (found.picture.length || found.layer.length || found.pending.length || found.not_read.length || found.marks?.length || found.marks_pending?.length || scansOf(db, [package_item_id]).has(package_item_id))) {
    recordEvent(db, {
      correlation_id: `scan-read-${randomUUID()}`,
      rfp_id: item.rfp_id,
      event_type: "package_item.scan_read",
      actor_type: "system",
      actor_id: "ingest.readPassages",
      related_object_type: "package_item",
      related_object_id: package_item_id,
      metadata: { scans: found },
    });
  }
  const saved = db.select().from(document_reads).where(eq(document_reads.package_item_id, package_item_id)).get()!;
  return coverageOf(saved, found ?? scansOf(db, [package_item_id]).get(package_item_id));
}

/** A failed or unsupported read overwrites every count, not just the ones it has. */
const emptyCounts = { source_chars: 0, passage_chars: 0, passage_count: 0, page_count: null, pages_read: null, pages_without_text: 0, capped: false, message: null, reader: null };

/** The coverage count for each file of an RFP that has been read for passages. */
export function passageCoverage(db: Db, rfp_id: string): FileCoverage[] {
  const rows = db.select().from(document_reads).where(eq(document_reads.rfp_id, rfp_id)).all();
  const scans = scansOf(db, rows.map((r) => r.package_item_id));
  return rows.map((r) => coverageOf(r, scans.get(r.package_item_id)));
}

/** One file's passages in reading order. */
export function passagesOf(db: Db, package_item_id: string) {
  return db.select().from(document_passages).where(eq(document_passages.package_item_id, package_item_id)).orderBy(asc(document_passages.ordinal)).all();
}

/**
 * The file's passages, read now if it never was (a file stored before passages existed). When no layout reader can take it but its page text is stored, the passages are cut
 * from that text instead, and the read says so, so a file extraction could read before is never
 * left out.
 */
export async function ensurePassages(db: Db, package_item_id: string): Promise<FileCoverage> {
  const stored = db.select().from(document_reads).where(eq(document_reads.package_item_id, package_item_id)).get();
  const first = stored ? coverageOf(stored, scansOf(db, [package_item_id]).get(package_item_id)) : await readPassages(db, package_item_id);
  if (first.status === "read") return first;
  const chunks = db.select({ locator_value: document_chunks.locator_value, text: document_chunks.text }).from(document_chunks).where(eq(document_chunks.package_item_id, package_item_id)).orderBy(asc(document_chunks.ordinal)).all();
  if (!chunks.length) return first;
  const why = first.message ?? "No layout reader takes this file";
  const cov = await readPassages(db, package_item_id, { reader: { name: PAGE_TEXT_READER, read: async () => pageTextPassages(chunks) } });
  const message = `${why.replace(/[.\s]+$/, "")}. Its passages were cut from its page text instead.`;
  db.update(document_reads).set({ message }).where(eq(document_reads.package_item_id, package_item_id)).run();
  return { ...cov, message };
}
