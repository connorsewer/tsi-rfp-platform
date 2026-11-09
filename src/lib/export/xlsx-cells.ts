import JSZip from "jszip";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

/**
 * D-451. Write text into named cells of the buyer's own workbook and leave the rest of the file as
 * they sent it. The workbook is not rebuilt: only the sheet parts that get a cell change, and
 * styles.xml only gains copies of an answer cell's own format with wrapping on. Every other part
 * (shared strings, validation lists, SharePoint metadata, printer settings) keeps its bytes.
 * Text goes in as an inline string, so the shared string table is never touched.
 */

export interface CellWrite {
  sheet: string;
  /** "G12" */
  cell: string;
  text: string;
}

/** A write the file can't take, worded for the person who pressed Download. */
export class CellWriteError extends Error {}

/** Excel's own limit on what one cell holds. */
export const CELL_MAX_CHARACTERS = 32_767;

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

// XML 1.0 allows tab, line feed and carriage return below 0x20, and nothing at 0xFFFE or 0xFFFF.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The words as a cell can hold them: characters XML refuses are dropped, line breaks are kept as "\n". */
export function cellWords(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(NOT_XML, "");
}

/** "AB12" -> { col: 28, row: 12 }. */
export function parseRef(ref: string): { col: number; row: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref.trim().toUpperCase());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(m[2]) };
}

function letters(col: number): string {
  let s = "";
  for (let x = col; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

const elements = (parent: Element, local: string): Element[] => {
  const out: Element[] = [];
  for (let n = parent.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && (n as Element).localName === local) out.push(n as Element);
  return out;
};

function parse(xml: string, part: string): Document {
  const errors: string[] = [];
  const doc = new DOMParser({ errorHandler: { warning: () => {}, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(xml, "text/xml");
  if (errors.length || !doc.documentElement) throw new CellWriteError(`The workbook's part ${part} could not be read, so nothing was written.`);
  return doc;
}

/** Resolves a relationship target against the folder of the part that names it. */
function resolve(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** Sheet name -> its part path, read from the workbook and its relationships. */
async function sheetParts(zip: JSZip): Promise<Map<string, string>> {
  const workbookPath = "xl/workbook.xml";
  const wb = zip.file(workbookPath);
  const rels = zip.file("xl/_rels/workbook.xml.rels");
  if (!wb || !rels) throw new CellWriteError("This file is not an Excel workbook (.xlsx), so it cannot be filled.");
  const targets = new Map<string, string>();
  for (const r of Array.from(parse(await rels.async("string"), "xl/_rels/workbook.xml.rels").getElementsByTagName("Relationship"))) {
    targets.set(r.getAttribute("Id") ?? "", resolve(workbookPath, r.getAttribute("Target") ?? ""));
  }
  const out = new Map<string, string>();
  for (const s of Array.from(parse(await wb.async("string"), workbookPath).getElementsByTagNameNS(MAIN_NS, "sheet"))) {
    const target = targets.get(s.getAttributeNS(REL_NS, "id") ?? "");
    if (target) out.set(s.getAttribute("name") ?? "", target);
  }
  return out;
}

interface Merge { top: number; left: number; bottom: number; right: number }

function mergesOf(doc: Document): Merge[] {
  return Array.from(doc.getElementsByTagNameNS(MAIN_NS, "mergeCell")).flatMap((m) => {
    const [a, b] = (m.getAttribute("ref") ?? "").split(":");
    const p = parseRef(a ?? "");
    const q = parseRef(b ?? a ?? "");
    return p && q ? [{ top: p.row, left: p.col, bottom: q.row, right: q.col }] : [];
  });
}

/**
 * Styles: for each answer cell's `s`, the index of a format that is the same one with wrapping on.
 * A format that already wraps is used as it is. Otherwise one copy per source format is appended at
 * the end of cellXfs, keeping the source's alignment and adding wrapText="1" and applyAlignment="1".
 * The edit is made on the text, so every other byte of styles.xml (fonts, fills, borders, dxfs,
 * cellStyleXfs and every existing xf) stays as it was; only the cellXfs count changes.
 */
class Wrapping {
  private xfs: string[] | null = null;
  private added: string[] = [];
  private made = new Map<number, number>();

  constructor(private xml: string | null) {}

  get changed(): boolean {
    return this.added.length > 0;
  }

  private list(): string[] {
    if (this.xfs) return this.xfs;
    const block = this.xml ? /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(this.xml) : null;
    this.xfs = block ? (block[1].match(/<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g) ?? []) : [];
    return this.xfs;
  }

  styleFor(s: number): number {
    const known = this.made.get(s);
    if (known !== undefined) return known;
    const xf = this.list()[s];
    if (!xf) return s;
    const alignment = /<alignment\b[^>]*?\/?>/.exec(xf)?.[0];
    if (alignment && /\bwrapText="(1|true)"/.test(alignment)) {
      this.made.set(s, s);
      return s;
    }
    let copy = /\bapplyAlignment="[^"]*"/.test(xf) ? xf.replace(/\bapplyAlignment="[^"]*"/, 'applyAlignment="1"') : xf.replace(/^<xf\b/, '<xf applyAlignment="1"');
    if (alignment) {
      const wrapped = /\bwrapText="[^"]*"/.test(alignment) ? alignment.replace(/\bwrapText="[^"]*"/, 'wrapText="1"') : alignment.replace(/^<alignment\b/, '<alignment wrapText="1"');
      copy = copy.replace(alignment, wrapped);
    } else if (/\/>$/.test(copy) && !/<\/xf>$/.test(copy)) {
      copy = `${copy.slice(0, -2).trimEnd()}><alignment wrapText="1"/></xf>`;
    } else {
      // CT_Xf: alignment comes before protection and extLst.
      const at = copy.search(/<protection\b|<extLst\b|<\/xf>$/);
      copy = `${copy.slice(0, at)}<alignment wrapText="1"/>${copy.slice(at)}`;
    }
    const index = this.list().length + this.added.length;
    this.added.push(copy);
    this.made.set(s, index);
    return index;
  }

  serialize(): string {
    const xml = this.xml!;
    const total = this.list().length + this.added.length;
    return xml.replace(/(<cellXfs\b[^>]*?)(\/?)>([\s\S]*?)<\/cellXfs>/, (_all, open: string, _slash: string, body: string) => {
      const counted = /\bcount="[^"]*"/.test(open) ? open.replace(/\bcount="[^"]*"/, `count="${total}"`) : `${open} count="${total}"`;
      return `${counted}>${body}${this.added.join("")}</cellXfs>`;
    });
  }
}

function serialize(doc: Document): string {
  const out = new XMLSerializer().serializeToString(doc);
  // xmldom drops the declaration's standalone flag on the way out; Excel writes it, so keep it.
  return out.startsWith("<?xml") ? out : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${out}`;
}

/** The row element for `r`, made and put in row order when the sheet has none. */
function rowFor(doc: Document, sheetData: Element, r: number): Element {
  let after: Element | null = null;
  for (const row of elements(sheetData, "row")) {
    const n = Number(row.getAttribute("r"));
    if (n === r) return row;
    if (n > r) {
      after = row;
      break;
    }
  }
  const row = doc.createElementNS(MAIN_NS, "row");
  row.setAttribute("r", String(r));
  sheetData.insertBefore(row, after);
  return row;
}

/** The cell element for `ref`, made and put in column order when the row has none. */
function cellFor(doc: Document, row: Element, ref: string, col: number): Element {
  let after: Element | null = null;
  for (const c of elements(row, "c")) {
    const at = parseRef(c.getAttribute("r") ?? "")?.col;
    if (at === col) return c;
    if (at !== undefined && at > col) {
      after = c;
      break;
    }
  }
  const c = doc.createElementNS(MAIN_NS, "c");
  c.setAttribute("r", ref);
  row.insertBefore(c, after);
  // "spans" is a hint of the columns the row uses; keep it true when the new cell widens it.
  const spans = /^(\d+):(\d+)$/.exec(row.getAttribute("spans") ?? "");
  if (spans) row.setAttribute("spans", `${Math.min(Number(spans[1]), col)}:${Math.max(Number(spans[2]), col)}`);
  return c;
}

function widenDimension(doc: Document, col: number, r: number): void {
  const dim = doc.getElementsByTagNameNS(MAIN_NS, "dimension")[0];
  if (!dim) return;
  const [a, b] = (dim.getAttribute("ref") ?? "").split(":");
  const p = parseRef(a ?? "");
  const q = parseRef(b ?? a ?? "");
  if (!p || !q) return;
  const ref = `${letters(Math.min(p.col, col))}${Math.min(p.row, r)}:${letters(Math.max(q.col, col))}${Math.max(q.row, r)}`;
  if (ref !== dim.getAttribute("ref")) dim.setAttribute("ref", ref);
}

/**
 * The workbook with each write in its cell. Refuses, before anything is written, a sheet the file
 * doesn't have, a cell inside a merged range other than its top-left, a cell that holds a formula,
 * and text longer than a cell holds.
 */
export async function writeCells(original: Buffer, writes: readonly CellWrite[]): Promise<Buffer> {
  const zip = await JSZip.loadAsync(original);
  const parts = await sheetParts(zip);

  const bySheet = new Map<string, Array<CellWrite & { col: number; row: number; words: string }>>();
  for (const w of writes) {
    if (!parts.has(w.sheet)) throw new CellWriteError(`The workbook has no sheet named "${w.sheet}".`);
    const at = parseRef(w.cell);
    if (!at) throw new CellWriteError(`"${w.cell}" is not a cell address.`);
    const words = cellWords(w.text);
    if (words.length > CELL_MAX_CHARACTERS) throw new CellWriteError(`The answer for ${w.sheet} ${w.cell} has ${words.length.toLocaleString("en-US")} characters. An Excel cell holds ${CELL_MAX_CHARACTERS.toLocaleString("en-US")}, so shorten it first.`);
    const list = bySheet.get(w.sheet) ?? [];
    list.push({ ...w, cell: `${letters(at.col)}${at.row}`, ...at, words });
    bySheet.set(w.sheet, list);
  }

  const stylesFile = zip.file("xl/styles.xml");
  const wrapping = new Wrapping(stylesFile ? await stylesFile.async("string") : null);
  const changed = new Map<string, string>();

  for (const [sheet, list] of bySheet) {
    const part = parts.get(sheet)!;
    const file = zip.file(part);
    if (!file) throw new CellWriteError(`The workbook's sheet "${sheet}" is missing from the file.`);
    const doc = parse(await file.async("string"), part);
    const sheetData = doc.getElementsByTagNameNS(MAIN_NS, "sheetData")[0];
    if (!sheetData) throw new CellWriteError(`The workbook's sheet "${sheet}" has no cells to fill.`);
    const merges = mergesOf(doc);

    for (const w of list) {
      const merged = merges.find((m) => w.row >= m.top && w.row <= m.bottom && w.col >= m.left && w.col <= m.right);
      if (merged && (merged.top !== w.row || merged.left !== w.col)) {
        throw new CellWriteError(`${sheet} ${w.cell} is inside merged cells that start at ${letters(merged.left)}${merged.top}, so the answer has no cell of its own. On Triage › Files and checks, press Read this file again on its row.`);
      }
      const c = cellFor(doc, rowFor(doc, sheetData, w.row), w.cell, w.col);
      if (elements(c, "f").length) throw new CellWriteError(`${sheet} ${w.cell} holds a formula, so Signet will not write over it. On Triage › Files and checks, press Read this file again on its row.`);
      for (const child of [...elements(c, "v"), ...elements(c, "is")]) c.removeChild(child);
      const s = Number(c.getAttribute("s") ?? "0");
      const style = wrapping.styleFor(Number.isFinite(s) ? s : 0);
      if (style !== 0 || c.hasAttribute("s")) c.setAttribute("s", String(style));
      c.setAttribute("t", "inlineStr");
      const is = doc.createElementNS(MAIN_NS, "is");
      const t = doc.createElementNS(MAIN_NS, "t");
      t.setAttributeNS(XML_NS, "xml:space", "preserve");
      t.appendChild(doc.createTextNode(w.words));
      is.appendChild(t);
      c.appendChild(is);
      widenDimension(doc, w.col, w.row);
    }
    changed.set(part, serialize(doc));
  }
  if (wrapping.changed) changed.set("xl/styles.xml", wrapping.serialize());

  // Every changed part must read back as XML before the file is handed out.
  for (const [part, xml] of changed) parse(xml, part);
  for (const [part, xml] of changed) zip.file(part, xml);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
