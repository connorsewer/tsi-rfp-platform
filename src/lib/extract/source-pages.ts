import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, package_items, requirement_reads } from "@/lib/domain/schema";
import { readableLocator } from "@/lib/decide/decision-view";
import { inDocumentOrder } from "./outline";

/**
 * Parsing step 3 (D-196): what Requirements shows beside the list. A file's passages, each with where
 * it sits on the page and the row it became, so selecting a row finds its words on the RFP and
 * selecting words finds their row. A PDF's pages are drawn in the browser from the file itself;
 * any other file is shown as its passages in order.
 */

/** What a passage became: a row of that kind, a row the two reads differ on, page furniture, or not read yet. */
export type PassageMark = "question" | "instruction" | "boilerplate" | "heading" | "confirm" | "unlisted" | "unread";

export interface SourcePassage {
  id: string;
  /** "page 4", "paragraph 12", "Sheet1 row 5". */
  where: string;
  page: number | null;
  /** Boxes in PDF user space, [page, x0, y0, x1, y1]; empty for any other file. */
  boxes: Array<[number, number, number, number, number]>;
  /** The words, for a file without pages to draw; null for a PDF, whose page shows them. */
  text: string | null;
  /** The row the passage is in, when it is in one, with the buyer's number for it and its first words. */
  row: string | null;
  label: string | null;
  words: string | null;
  mark: PassageMark;
}

export interface SourcePages {
  package_item_id: string;
  name: string;
  /** "pdf" draws pages; "text" lists the passages. */
  shape: "pdf" | "text";
  pages: number | null;
  passages: SourcePassage[];
}

const isPdf = (mime: string | null, name: string | null) => mime === "application/pdf" || !!name?.toLowerCase().endsWith(".pdf");

/** A file's passages as Requirements draws them, or null when the file isn't this RFP's or has no passages. */
export function sourcePages(db: Db, rfp_id: string, package_item_id: string): SourcePages | null {
  const item = db.select().from(package_items).where(and(eq(package_items.package_item_id, package_item_id), eq(package_items.rfp_id, rfp_id))).get();
  if (!item) return null;
  const passages = db.select().from(document_passages).where(eq(document_passages.package_item_id, package_item_id)).orderBy(document_passages.ordinal).all();
  if (!passages.length) return null;
  const read = db.select().from(requirement_reads).where(eq(requirement_reads.package_item_id, package_item_id)).orderBy(desc(requirement_reads.read_at), sql`rowid desc`).get();
  const unread = new Set(read?.unaccounted_ids ?? []);
  const rowOf = new Map<string, { id: string; kind: string; differ: boolean; label: string | null; words: string }>();
  for (const r of inDocumentOrder(db, rfp_id))
    for (const p of r.passage_ids ?? []) rowOf.set(p, { id: r.requirement_id, kind: r.kind, differ: !!r.second_read_kind, label: r.source_label, words: firstWords(r.requirement_text) });
  const pdf = isPdf(item.mime_type, item.original_filename) && passages.some((p) => p.page !== null);
  return {
    package_item_id,
    name: item.original_filename ?? item.normalized_display_name,
    shape: pdf ? "pdf" : "text",
    pages: pdf ? Math.max(...passages.map((p) => p.page_end ?? p.page ?? 0)) : null,
    passages: passages.map((p) => {
      const row = rowOf.get(p.passage_id);
      const mark: PassageMark = row ? (row.differ ? "confirm" : markOf(row.kind)) : unread.has(p.passage_id) ? "unread" : "unlisted";
      return {
        id: p.passage_id,
        where: p.page ? `page ${p.page}` : readableLocator(p.locator),
        page: p.page,
        boxes: pdf ? p.anchor.flatMap((a) => ("box" in a ? [[a.page, ...a.box] as [number, number, number, number, number]] : [])) : [],
        text: pdf ? null : p.text,
        row: row?.id ?? null,
        label: row?.label ?? null,
        words: row?.words ?? null,
        mark,
      };
    }),
  };
}

/** A row's first few words, enough to name it aloud. */
export const firstWords = (text: string, n = 8): string => {
  const words = text.trim().split(/\s+/);
  return words.length > n ? `${words.slice(0, n).join(" ")}…` : words.join(" ");
};

const markOf = (kind: string): PassageMark => (kind === "question" || kind === "instruction" || kind === "boilerplate" || kind === "heading" ? kind : "boilerplate");

/**
 * The stored PDF of one of the RFP's files, for the page view, or null when it isn't a PDF, isn't
 * this RFP's, or isn't where the package keeps files (`data/packages/<rfp>/`).
 */
export function storedPdf(db: Db, rfp_id: string, package_item_id: string): { bytes: Buffer; name: string } | null {
  const item = db.select().from(package_items).where(and(eq(package_items.package_item_id, package_item_id), eq(package_items.rfp_id, rfp_id))).get();
  if (!item || !isPdf(item.mime_type, item.original_filename)) return null;
  try {
    // Resolved through links, so a symlink inside the folder can't reach out of it.
    const file = fs.realpathSync(path.resolve(item.storage_reference));
    if (!file.startsWith(fs.realpathSync(path.resolve("data", "packages", rfp_id)) + path.sep)) return null;
    return { bytes: fs.readFileSync(file), name: item.original_filename ?? item.normalized_display_name };
  } catch {
    return null;
  }
}
