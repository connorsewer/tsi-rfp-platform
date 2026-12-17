import { log } from "@/lib/log/logger";
import fs from "node:fs";
import zlib from "node:zlib";
import mammoth from "mammoth";
import { checkZip, DOCX_LIMITS } from "../zip-guard";
import type { ExtractedChunk } from "./types";

/** mammoth builds the whole document in memory; past this much text it can exhaust the heap, which no catch survives (D-054). */
export const MAMMOTH_MAX_BYTES = 32 * 1024 * 1024;
/** Neil's largest export file has about 14,000 blocks; three million tiny ones held a gigabyte (D-054). */
const MAX_BLOCKS = 200_000;

/** D-638: a table's cells, each paragraph and list item a line; `text` keeps the RFP reader's one-line rows. */
export interface DocxTable {
  header: boolean;
  rows: string[][];
}

export type DocxChunk = ExtractedChunk & { table?: DocxTable };

export interface DocxExtractionResult {
  chunks: DocxChunk[];
  /** "raw_xml_fallback" when mammoth couldn't convert the file (e.g. it OOM'd on a huge doc). */
  method: "mammoth" | "raw_xml_fallback";
}

/**
 * `mammoth` to HTML, split into paragraph and table chunks. Falls back to
 * parsing `word/document.xml` straight out of the zip (* see docs/recon/library-structure-2026-09-22.md "Method" note: mammoth OOM'd
 * in-process on a 524k-word docx on this machine).
 */
/** `cells` (the Library's documents, D-638) adds each table's cells; other readers keep only `text`. */
export async function extractDocxText(filePath: string, opts: { cells?: boolean } = {}): Promise<DocxExtractionResult> {
  const buf = fs.readFileSync(filePath);
  const sizes = checkZip(buf, DOCX_LIMITS, "This Word file");
  if ((sizes.get("word/document.xml") ?? 0) > MAMMOTH_MAX_BYTES) {
    const xml = readZipEntryText(buf, "word/document.xml");
    if (!xml) throw new Error(`extractDocxText: ${filePath} has no word/document.xml (not a valid .docx?)`);
    return { chunks: extractFromDocumentXml(xml), method: "raw_xml_fallback" };
  }
  try {
    const chunks = await extractWithMammoth(filePath, opts.cells ?? false);
    return { chunks, method: "mammoth" };
  } catch (err) {
    log.warn("ingest", "mammoth failed, reading word/document.xml instead", { file: filePath, err });
    const xml = readZipEntryText(buf, "word/document.xml");
    if (!xml) throw new Error(`extractDocxText: ${filePath} has no word/document.xml (not a valid .docx?)`);
    return { chunks: extractFromDocumentXml(xml), method: "raw_xml_fallback" };
  }
}

async function extractWithMammoth(filePath: string, cells: boolean): Promise<DocxChunk[]> {
  // Strip active content (05_AI/04 control 5): never fetch external files, never
  // embed image bytes — we only need text.
  const result = await mammoth.convertToHtml(
    { path: filePath },
    { externalFileAccess: false, convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: "" })) },
  );
  const blocks = topLevelBlocks(result.value, /^(p|h[1-6]|ul|ol|table)$/);
  const chunks: DocxChunk[] = [];
  let paragraphN = 0;
  let tableN = 0;
  for (const block of blocks) {
    if (block.tag === "table") {
      tableN++;
      const text = htmlTableToText(block.inner);
      if (text) chunks.push({ ordinal: chunks.length, locator_type: "table", locator_value: `table ${tableN}`, text, char_count: text.length, ...(cells ? { table: htmlTableCells(block.inner) } : {}) });
    } else {
      paragraphN++;
      const text = (block.tag === "ul" || block.tag === "ol" ? listHtmlToText(block.inner) : stripHtml(block.inner)).trim();
      if (text) chunks.push({ ordinal: chunks.length, locator_type: "paragraph", locator_value: `paragraph ${paragraphN}`, text, char_count: text.length });
    }
  }
  return chunks;
}

/** Depth-tracked scan for direct-child block elements matching `tagPattern`. Safe against nested same-name tags (e.g. a table inside a table cell). */
export function topLevelBlocks(html: string, tagPattern: RegExp): { tag: string; inner: string }[] {
  // Names may carry a namespace ("w:p"): without the colon the raw-XML fallback found no blocks at all.
  const tagRe = /<(\/?)([a-zA-Z][\w:.-]*)\b[^>]*?(\/?)>/g;
  const VOID = new Set(["br", "img", "hr", "meta", "link", "input"]);
  const blocks: { tag: string; inner: string }[] = [];
  let depth = 0;
  let currentTag: string | null = null;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    const [full, closing, rawTag, selfClosingSlash] = m;
    const tag = rawTag.toLowerCase();
    const selfClosing = Boolean(selfClosingSlash) || VOID.has(tag);
    if (depth === 0) {
      if (closing) continue; // stray close tag outside any tracked block
      if (!tagPattern.test(tag)) continue;
      if (blocks.length >= MAX_BLOCKS) throw new Error(`This Word file has more than ${MAX_BLOCKS.toLocaleString("en-US")} paragraphs and tables, more than this app reads. Split it and upload the parts.`);
      currentTag = tag;
      start = m.index;
      depth = selfClosing ? 0 : 1;
      if (selfClosing) blocks.push({ tag, inner: full });
      continue;
    }
    if (tag !== currentTag || selfClosing) continue;
    depth += closing ? -1 : 1;
    if (depth === 0) {
      const end = m.index + full.length;
      blocks.push({ tag: currentTag!, inner: html.slice(start, end) });
      currentTag = null;
    }
  }
  return blocks;
}

/**
 * A Word list, one item to a line: "1." for a numbered item, "-" for a bullet, two spaces of
 * indent per level. Flattened to one run of words, the items run together ("Proposed platform
 * Functional capabilities mapped to ...") and extraction has to guess where each one ends, so
 * it splits, merges and rewords them. `listHtml` is the whole list element.
 */
export function listHtmlToText(listHtml: string, depth = 0, bullet = "-"): string {
  const open = /^<(ul|ol)\b[^>]*>/i.exec(listHtml);
  const ordered = open?.[1].toLowerCase() === "ol";
  const inner = listHtml.slice(open ? open[0].length : 0).replace(/<\/(ul|ol)>\s*$/i, "");
  const lines: string[] = [];
  topLevelBlocks(inner, /^li$/).forEach((li, i) => {
    const body = li.inner.replace(/^<li\b[^>]*>/i, "").replace(/<\/li>\s*$/i, "");
    const nested = topLevelBlocks(body, /^(ul|ol)$/);
    const own = nested.reduce((rest, n) => rest.replace(n.inner, " "), body);
    const text = stripHtml(own).replace(/\s+/g, " ").trim();
    if (text) lines.push(`${"  ".repeat(depth)}${ordered ? `${i + 1}.` : bullet} ${text}`);
    for (const n of nested) {
      const sub = listHtmlToText(n.inner, depth + 1, bullet);
      if (sub) lines.push(sub);
    }
  });
  return lines.join("\n");
}

function htmlTableToText(tableHtml: string): string {
  const rows: string[] = [];
  for (const row of matchAll(tableHtml, /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...matchAll(row[1], /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => stripHtml(c[1]).trim());
    if (cells.some((c) => c)) rows.push(cells.join(" | "));
  }
  return rows.join("\n");
}

const CELL_BULLET = "•";

const innerOf = (el: string) => el.replace(/^<[^>]+>/, "").replace(/<\/[^>]+>\s*$/, "");

function cellLines(cellHtml: string): string {
  const blocks = topLevelBlocks(cellHtml, /^(p|h[1-6]|ul|ol|table)$/);
  if (!blocks.length) return stripHtml(cellHtml).replace(/\s+/g, " ").trim();
  return blocks
    .map((b) => (b.tag === "ul" || b.tag === "ol" ? listHtmlToText(b.inner, 0, CELL_BULLET) : b.tag === "table" ? htmlTableToText(b.inner) : stripHtml(b.inner).replace(/\s+/g, " ").trim()))
    .filter(Boolean)
    .join("\n");
}

const spanOf = (openTag: string, attr: string) => Math.max(1, Number(new RegExp(`\\b${attr}="(\\d+)"`, "i").exec(openTag)?.[1] ?? 1) || 1);

/** A merged cell's words sit in its first place, the places it covers (across and down) empty, so columns line up. */
function htmlTableCells(tableHtml: string): DocxTable {
  const rows: string[][] = [];
  const covered: number[] = [];
  let header = false;
  for (const tr of topLevelBlocks(innerOf(tableHtml), /^tr$/)) {
    const row: string[] = [];
    let c = 0;
    const tags = topLevelBlocks(innerOf(tr.inner), /^t[dh]$/);
    for (const cell of tags) {
      while (covered[c] > 0) c++;
      const open = /^<[^>]+>/.exec(cell.inner)?.[0] ?? "";
      const across = spanOf(open, "colspan");
      const down = spanOf(open, "rowspan");
      for (let k = 0; k < across; k++) {
        row[c + k] = k ? "" : cellLines(innerOf(cell.inner));
        covered[c + k] = down;
      }
      c += across;
    }
    for (let k = 0; k < covered.length; k++) if (covered[k] > 0) covered[k]--;
    const cells = Array.from({ length: Math.max(row.length, covered.length) }, (_, k) => row[k] ?? "");
    if (!cells.some((x) => x)) continue;
    if (!rows.length) header = (tags.length > 0 && tags.every((t) => t.tag === "th")) || cells.length > 2;
    rows.push(cells);
  }
  return { header, rows };
}

const HTML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (_m, code: string) => {
      if (code[0] === "#") {
        const cp = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
      }
      return HTML_ENTITIES[code.toLowerCase()] ?? _m;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function* matchAll(s: string, re: RegExp) {
  yield* s.matchAll(re);
}

/**
 * `word/document.xml` uses the same nesting hazard as HTML (a `w:tbl` can sit
 * inside a table cell), so it gets the same depth-tracked walker.
 */
function extractFromDocumentXml(xml: string): ExtractedChunk[] {
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const blocks = topLevelBlocks(body, /^w:(p|tbl)$/);
  const chunks: ExtractedChunk[] = [];
  let paragraphN = 0;
  let tableN = 0;
  for (const block of blocks) {
    if (block.tag === "w:tbl") {
      tableN++;
      const rows: string[] = [];
      for (const row of matchAll(block.inner, /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [...matchAll(row[1], /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)].map((c) => wordRunsToText(c[1]));
        if (cells.some((c) => c)) rows.push(cells.join(" | "));
      }
      const text = rows.join("\n");
      if (text) chunks.push({ ordinal: chunks.length, locator_type: "table", locator_value: `table ${tableN}`, text, char_count: text.length });
    } else {
      paragraphN++;
      const text = wordRunsToText(block.inner);
      if (text) chunks.push({ ordinal: chunks.length, locator_type: "paragraph", locator_value: `paragraph ${paragraphN}`, text, char_count: text.length });
    }
  }
  return chunks;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function wordRunsToText(xml: string): string {
  const parts: string[] = [];
  for (const t of matchAll(xml, /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
    parts.push(t[1].replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, code: string) => XML_ENTITIES[code.toLowerCase()] ?? m));
  }
  return parts.join("").trim();
}

// No new dependency. DOCX is a plain (non-zip64, non-encrypted) zip archive;
// this reads just the one entry we need via the central directory.
// ponytail: no zip64 support — fine for the office documents this module handles.
export function readZipEntryText(buf: Buffer, entryName: string): string | null {
  const EOCD_SIG = 0x06054b50;
  const CENTRAL_SIG = 0x02014b50;
  let eocd = -1;
  const searchFrom = Math.max(0, buf.length - 22 - 65536);
  for (let i = buf.length - 22; i >= searchFrom; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("readZipEntryText: not a zip file (no end-of-central-directory record)");
  const entryCount = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(offset) !== CENTRAL_SIG) break;
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLen);
    if (name === entryName) {
      const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const raw = buf.subarray(dataStart, dataStart + compressedSize);
      const bytes = compressionMethod === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw, { maxOutputLength: DOCX_LIMITS.entryBytes });
      return bytes.toString("utf8");
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}
