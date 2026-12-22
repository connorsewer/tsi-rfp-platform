import { asc, eq } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { document_chunks, package_items, source_references } from "@/lib/domain/schema";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { SourceLocator } from "@/lib/domain/source-reference";
import { replacedIds } from "@/lib/ingest/replaces";

/**
 * WO-extract item 1. Builds the untrusted document context for AI-TASK-003/004
 * out of `document_chunks`, with every chunk prefixed by its locator so a
 * citation the model emits ("page 7", "Mandatory Requirements row 12") resolves
 * back to a stored chunk.
 */

export interface ChunkLocator {
  ordinal: number;
  locator_type: string;
  locator_value: string;
  char_count: number;
}

export interface ContextItem {
  package_item_id: string;
  display_name: string;
  document_type: string;
  /** What the task sees: one segment per package item. */
  untrusted: UntrustedText;
  /** Every locator included, in order. Citations resolve against this. */
  locators: ChunkLocator[];
  /** One prefixed chunk per locator, same order. Windows are cut from these. */
  pieces: string[];
  chars: number;
  /** True when the char budget cut the item short. */
  truncated: boolean;
}

export interface DocumentContext {
  items: ContextItem[];
  documents: UntrustedText[];
  total_chars: number;
  /** package_item_id -> locators, so a citation can be checked. */
  locator_index: Map<string, ChunkLocator[]>;
  /**
   * Items left out because `version_status` is `reference`. Day-review H5: a
   * model classification can shrink this set, so the caller can show what went.
   */
  excluded_reference: string[];
  /** Earlier copies a later file of the same name replaced (a revised addendum): only the newest is read. */
  excluded_superseded: string[];
  trimmed: string[];
}

export interface BuildContextOptions {
  maxChars?: number;
  /** Only these package items (requirements decomposes one item at a time). */
  package_item_ids?: string[];
}

const DEFAULT_MAX_CHARS = 180_000;

/** Questionnaire and solicitation first; TSI's own prior responses trimmed first. */
const PRIORITY = ["questionnaire", "solicitation", "submission_form", "pricing_form", "addendum", "terms", "attachment"];

export function priorityOf(document_type: string, filename: string | null): number {
  if (isSpreadsheet(filename)) return 0; // a workbook is the questionnaire whatever the inventory called it
  const i = PRIORITY.indexOf(document_type);
  if (i >= 0) return i;
  return document_type.includes("prior_response") || document_type === "reference" ? 99 : PRIORITY.length;
}

export function isSpreadsheet(filename: string | null | undefined): boolean {
  return /\.xlsx?$/i.test(filename ?? "");
}

function chunkPrefix(locator_value: string): string {
  return `[${locator_value}] `;
}

export function buildDocumentContext(db: Db, rfp_id: string, opts: BuildContextOptions = {}): DocumentContext {
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const allowed = opts.package_item_ids ? new Set(opts.package_item_ids) : null;

  const rows = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const excluded_reference: string[] = [];
  const excluded_superseded: string[] = [];
  const replaced = replacedIds(rows);
  const candidates = rows
    .filter((r) => (allowed ? allowed.has(r.package_item_id) : true))
    .filter((r) => {
      if (replaced.has(r.package_item_id)) {
        excluded_superseded.push(r.original_filename ?? r.normalized_display_name);
        return false;
      }
      if (r.version_status === "reference") {
        excluded_reference.push(r.original_filename ?? r.normalized_display_name);
        return false;
      }
      return true;
    })
    .sort((a, b) => priorityOf(a.document_type, a.original_filename) - priorityOf(b.document_type, b.original_filename) || a.normalized_display_name.localeCompare(b.normalized_display_name));

  const items: ContextItem[] = [];
  const trimmed: string[] = [];
  let remaining = maxChars;

  for (const row of candidates) {
    const name = row.original_filename ?? row.normalized_display_name;
    if (remaining <= 0) {
      trimmed.push(name);
      continue;
    }
    const built = buildItem(db, row.package_item_id, name, row.document_type, remaining);
    if (built.truncated) trimmed.push(name);
    if (built.locators.length === 0) continue;
    remaining -= built.chars;
    items.push(built);
  }

  return {
    items,
    documents: items.map((i) => i.untrusted),
    total_chars: items.reduce((n, i) => n + i.chars, 0),
    locator_index: new Map(items.map((i) => [i.package_item_id, i.locators] as const)),
    excluded_reference,
    excluded_superseded,
    trimmed,
  };
}

function buildItem(db: Db, package_item_id: string, display_name: string, document_type: string, budget: number): ContextItem {
  const chunks = db
    .select()
    .from(document_chunks)
    .where(eq(document_chunks.package_item_id, package_item_id))
    .orderBy(asc(document_chunks.ordinal))
    .all();

  const parts: string[] = [];
  const locators: ChunkLocator[] = [];
  let chars = 0;
  let truncated = false;

  for (const c of chunks) {
    const piece = chunkPrefix(c.locator_value) + c.text;
    if (chars + piece.length > budget) {
      truncated = true;
      break;
    }
    parts.push(piece);
    chars += piece.length + 1;
    locators.push({ ordinal: c.ordinal, locator_type: c.locator_type, locator_value: c.locator_value, char_count: c.char_count });
  }

  return {
    package_item_id,
    display_name,
    document_type,
    untrusted: { source_object_type: "package_item", source_object_id: package_item_id, text: parts.join("\n") },
    locators,
    pieces: parts,
    chars,
    truncated,
  };
}

/**
 * Persists a model's `SourceLocator` citations as `source_references` rows and
 * returns their ids. Lives here because metadata, requirements and gates all
 * need exactly this and nothing more (plan §5b rule 3: the app mints ids).
 */
export function writeSourceReferences(db: Db, citations: SourceLocator[], captured_by: string): string[] {
  const ids: string[] = [];
  for (const c of citations) {
    const row = db
      .insert(source_references)
      .values({
        source_object_type: c.source_object_type,
        source_object_id: c.source_object_id,
        locator_type: c.locator_type,
        locator_value: c.locator_value,
        evidence_text: c.evidence_text,
        captured_by,
      })
      .returning()
      .get();
    ids.push(row.source_reference_id);
  }
  return ids;
}

export interface ContextWindow {
  package_item_id: string;
  display_name: string;
  document_type: string;
  /** "pages 1–40", "rows 1–150". Goes in the task input so the model can label. */
  label: string;
  untrusted: UntrustedText;
  locators: ChunkLocator[];
}

/** Fixed window sizes in pages, rows and chars; no token counting, chars are close enough here. */
export const CONTEXT_WINDOW = { pages: 40, rows: 150, overlap: 2, maxChars: 60_000 } as const;

/**
 * WO-extract item 4: a 287-page PDF goes in windows of about 40 pages with an
 * overlap of 2. Row and paragraph chunks are far smaller, so they get a larger
 * window; either way a window is capped by `maxCharsPerWindow`.
 */
export function contextWindows(
  item: ContextItem,
  opts: { pageWindow?: number; rowWindow?: number; overlap?: number; maxCharsPerWindow?: number } = {},
): ContextWindow[] {
  const overlap = opts.overlap ?? CONTEXT_WINDOW.overlap;
  const maxCharsPerWindow = opts.maxCharsPerWindow ?? CONTEXT_WINDOW.maxChars;
  const isPaged = item.locators[0]?.locator_type === "page";
  const size = isPaged ? (opts.pageWindow ?? CONTEXT_WINDOW.pages) : (opts.rowWindow ?? CONTEXT_WINDOW.rows);

  const pieces = item.pieces;
  const windows: ContextWindow[] = [];
  let start = 0;

  while (start < item.locators.length) {
    let end = Math.min(start + size, item.locators.length);
    let text = pieces.slice(start, end).join("\n");
    while (text.length > maxCharsPerWindow && end > start + 1) {
      end -= 1;
      text = pieces.slice(start, end).join("\n");
    }
    const slice = item.locators.slice(start, end);
    windows.push({
      package_item_id: item.package_item_id,
      display_name: item.display_name,
      document_type: item.document_type,
      label: `${slice[0]?.locator_value ?? "start"} to ${slice[slice.length - 1]?.locator_value ?? "end"}`,
      untrusted: { source_object_type: "package_item", source_object_id: item.package_item_id, text },
      locators: slice,
    });
    if (end >= item.locators.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return windows;
}
