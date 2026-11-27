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
  /** A cell that may be left out (a short Yes or No beside the answer): when it is merged or holds a formula, it is skipped, not refused. */
  optional?: boolean;
  /** D-563: an optional cell that is also skipped when it already holds a value, since that value is the buyer's. */
  only_empty?: boolean;
  /** D-451: an X mark. Its cell keeps its own format (no wrapping), and empty text empties the cell. */
  mark?: boolean;
}

export interface WrittenFile {
  file: Buffer;
  /** The optional writes left out, with why: `held` when the cell already holds a value (`only_empty`). */
  skipped: Array<CellWrite & { reason: string; held?: boolean }>;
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

function parse(xml: string, _part: string): Document {
  const errors: string[] = [];
  const doc = new DOMParser({ errorHandler: { warning: () => {}, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(xml, "text/xml");
  if (errors.length || !doc.documentElement) throw new CellWriteError("Signet could not read part of the buyer's spreadsheet, so it wrote nothing. Ask the buyer for the file again.");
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
  if (!wb || !rels) throw new CellWriteError("This file is not an Excel spreadsheet (.xlsx), so Signet cannot fill it.");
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

/** The shared string table, by index; empty when the file has none. */
async function sharedStrings(zip: JSZip): Promise<string[]> {
  const rels = zip.file("xl/_rels/workbook.xml.rels");
  const rel = rels && Array.from(parse(await rels.async("string"), "xl/_rels/workbook.xml.rels").getElementsByTagName("Relationship")).find((r) => (r.getAttribute("Type") ?? "").endsWith("/sharedStrings"));
  const file = rel && zip.file(resolve("xl/workbook.xml", rel.getAttribute("Target") ?? ""));
  if (!file) return [];
  const sst = parse(await file.async("string"), "sharedStrings").documentElement!;
  return elements(sst, "si").map(runsText);
}

/** A string item's text: its own `t`, or its runs' (`r` > `t`); phonetic hints (`rPh`) are not the cell's words. */
function runsText(si: Element): string {
  return [...elements(si, "t"), ...elements(si, "r").flatMap((r) => elements(r, "t"))].map((t) => t.textContent ?? "").join("");
}

/** The text a cell shows as its value (a shared string, an inline string, a number), or "" when it has none. */
function valueOf(c: Element | undefined, shared: string[]): string {
  if (!c) return "";
  if (c.getAttribute("t") === "s") return shared[Number(elements(c, "v")[0]?.textContent ?? "")] ?? "";
  const is = elements(c, "is")[0];
  if (is) return runsText(is);
  return elements(c, "v")[0]?.textContent ?? "";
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

/** OOXML lets a writer leave out row and cell addresses; Signet does not guess them. */
const UNNUMBERED = "This sheet lists some rows or cells without their addresses, so Signet cannot place an answer safely. Type the answers into the buyer's spreadsheet by hand.";

/** The format a new cell shows before anything is in it: its row's when the row sets one, else its column's. */
function defaultStyle(doc: Document, row: Element, col: number): string | null {
  if (row.getAttribute("customFormat") === "1" || row.getAttribute("customFormat") === "true") return row.getAttribute("s");
  for (const c of Array.from(doc.getElementsByTagNameNS(MAIN_NS, "col"))) {
    if (Number(c.getAttribute("min")) <= col && col <= Number(c.getAttribute("max"))) return c.getAttribute("style");
  }
  return null;
}

/** The row element for `r`, made and put in row order when the sheet has none. */
function rowFor(doc: Document, sheetData: Element, r: number): Element {
  let after: Element | null = null;
  for (const row of elements(sheetData, "row")) {
    if (!row.getAttribute("r")) throw new CellWriteError(UNNUMBERED);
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
    if (at === undefined) throw new CellWriteError(UNNUMBERED);
    if (at === col) return c;
    if (at !== undefined && at > col) {
      after = c;
      break;
    }
  }
  const c = doc.createElementNS(MAIN_NS, "c");
  c.setAttribute("r", ref);
  const style = defaultStyle(doc, row, col);
  if (style) c.setAttribute("s", style);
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
export async function writeCells(original: Buffer, writes: readonly CellWrite[]): Promise<WrittenFile> {
  const zip = await JSZip.loadAsync(original);
  const parts = await sheetParts(zip);
  // Read only when a write needs to know what a cell holds, so a file whose string table is odd still fills its answers.
  const shared = writes.some((w) => w.only_empty) ? await sharedStrings(zip) : [];

  const bySheet = new Map<string, Array<CellWrite & { col: number; row: number; words: string }>>();
  for (const w of writes) {
    if (!parts.has(w.sheet)) throw new CellWriteError(`The spreadsheet has no sheet named "${w.sheet}".`);
    const at = parseRef(w.cell);
    if (!at) throw new CellWriteError(`"${w.cell}" is not a cell address.`);
    const words = cellWords(w.text);
    if (words.length > CELL_MAX_CHARACTERS) throw new CellWriteError(`The answer for ${w.sheet} ${w.cell} has ${words.length.toLocaleString("en-US")} characters. An Excel cell holds ${CELL_MAX_CHARACTERS.toLocaleString("en-US")} characters, so shorten it first.`);
    const list = bySheet.get(w.sheet) ?? [];
    list.push({ ...w, cell: `${letters(at.col)}${at.row}`, ...at, words });
    bySheet.set(w.sheet, list);
  }

  const stylesFile = zip.file("xl/styles.xml");
  const wrapping = new Wrapping(stylesFile ? await stylesFile.async("string") : null);
  const changed = new Map<string, string>();
  const skipped: WrittenFile["skipped"] = [];

  for (const [sheet, list] of bySheet) {
    const part = parts.get(sheet)!;
    const file = zip.file(part);
    if (!file) throw new CellWriteError(`The spreadsheet's sheet "${sheet}" is missing from the file.`);
    const doc = parse(await file.async("string"), part);
    const sheetData = doc.getElementsByTagNameNS(MAIN_NS, "sheetData")[0];
    if (!sheetData) throw new CellWriteError(`The spreadsheet's sheet "${sheet}" has no cells to fill.`);
    const merges = mergesOf(doc);
    const cellAt = (row: number, col: number) => {
      const r = elements(sheetData, "row").find((x) => Number(x.getAttribute("r")) === row);
      return r && elements(r, "c").find((x) => parseRef(x.getAttribute("r") ?? "")?.col === col);
    };
    const cellHas = (row: number, col: number, local: string) => {
      const c = cellAt(row, col);
      return !!c && elements(c, local).length > 0;
    };

    for (const w of list) {
      const merged = merges.find((m) => w.row >= m.top && w.row <= m.bottom && w.col >= m.left && w.col <= m.right);
      const offTopLeft = !!merged && (merged.top !== w.row || merged.left !== w.col);
      if (w.optional && (offTopLeft || cellHas(w.row, w.col, "f"))) {
        skipped.push({ sheet: w.sheet, cell: w.cell, text: w.text, optional: true, reason: offTopLeft ? "It is inside merged cells." : "It holds a formula." });
        continue;
      }
      if (w.optional && w.only_empty && valueOf(cellAt(w.row, w.col), shared).trim()) {
        skipped.push({ sheet: w.sheet, cell: w.cell, text: w.text, optional: true, only_empty: true, held: true, reason: "It holds the buyer's words." });
        continue;
      }
      if (merged && offTopLeft) {
        throw new CellWriteError(`${sheet} ${w.cell} is inside merged cells that start at ${letters(merged.left)}${merged.top}, so the answer has no cell of its own. Type this answer into that cell in the buyer's spreadsheet by hand, or ask the buyer for a file where the cell is open.`);
      }
      if (w.mark && w.words === "") {
        // Emptying a mark cell: a cell that is not there is empty already.
        const r = elements(sheetData, "row").find((x) => Number(x.getAttribute("r")) === w.row);
        const c = r && elements(r, "c").find((x) => parseRef(x.getAttribute("r") ?? "")?.col === w.col);
        if (!c) continue;
        for (const child of [...elements(c, "v"), ...elements(c, "is")]) c.removeChild(child);
        c.removeAttribute("t");
        c.removeAttribute("vm");
        c.removeAttribute("cm");
        continue;
      }
      const c = cellFor(doc, rowFor(doc, sheetData, w.row), w.cell, w.col);
      if (elements(c, "f").length) throw new CellWriteError(`${sheet} ${w.cell} holds a formula, so Signet will not write over it. Type this answer into that cell in the buyer's spreadsheet by hand, or ask the buyer for a file where the cell is open.`);
      for (const child of [...elements(c, "v"), ...elements(c, "is")]) c.removeChild(child);
      // A rich value or picture in the cell (vm, cm) does not belong on text.
      c.removeAttribute("vm");
      c.removeAttribute("cm");
      const s = Number(c.getAttribute("s") ?? "0");
      const own = Number.isFinite(s) ? s : 0;
      const style = w.mark ? own : wrapping.styleFor(own);
      if (style !== 0 || c.hasAttribute("s")) c.setAttribute("s", String(style));
      c.setAttribute("t", "inlineStr");
      const is = doc.createElementNS(MAIN_NS, "is");
      const t = doc.createElementNS(MAIN_NS, "t");
      t.setAttributeNS(XML_NS, "xml:space", "preserve");
      t.appendChild(doc.createTextNode(w.words));
      is.appendChild(t);
      // CT_Cell: is comes before extLst.
      c.insertBefore(is, elements(c, "extLst")[0] ?? null);
      widenDimension(doc, w.col, w.row);
    }
    changed.set(part, serialize(doc));
  }
  if (wrapping.changed) changed.set("xl/styles.xml", wrapping.serialize());

  // Every changed part must read back as XML before the file is handed out.
  for (const [part, xml] of changed) parse(xml, part);
  for (const [part, xml] of changed) zip.file(part, xml);
  const file = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  return { file, skipped };
}

/**
 * D-505: a working copy names itself with one custom file property, so the copy that comes back is
 * matched to the one that went out. Writing it touches three small parts (the custom properties
 * part, the package's relationships and the content types); every other part keeps its bytes.
 */
export const COPY_PROPERTY = "SignetWorkingCopy";

const CUSTOM_PART = "docProps/custom.xml";
const CUSTOM_TYPE = "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const CUSTOM_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const CUSTOM_NS = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties";
const VT_NS = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes";
const COPY_ID = /^[0-9a-f-]{36}$/;

/** The workbook with its working copy id set as a custom property. */
export async function withCopyId(file: Buffer, copy_id: string): Promise<Buffer> {
  if (!COPY_ID.test(copy_id)) throw new Error("withCopyId: a copy id is a uuid.");
  const zip = await JSZip.loadAsync(file);
  const existing = await zip.file(CUSTOM_PART)?.async("string");
  const doc = parse(existing ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="${CUSTOM_NS}" xmlns:vt="${VT_NS}"/>`, CUSTOM_PART);
  const root = doc.documentElement!;
  const props = elements(root, "property");
  for (const p of props) if (p.getAttribute("name") === COPY_PROPERTY) root.removeChild(p);
  // Custom property ids start at 2.
  const pid = Math.max(1, ...elements(root, "property").map((p) => Number(p.getAttribute("pid")) || 1)) + 1;
  const prop = doc.createElementNS(CUSTOM_NS, "property");
  prop.setAttribute("fmtid", "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}");
  prop.setAttribute("pid", String(pid));
  prop.setAttribute("name", COPY_PROPERTY);
  const value = doc.createElementNS(VT_NS, "vt:lpwstr");
  value.appendChild(doc.createTextNode(copy_id));
  prop.appendChild(value);
  root.appendChild(prop);
  zip.file(CUSTOM_PART, serialize(doc));

  if (!existing) {
    const types = await zip.file("[Content_Types].xml")?.async("string");
    if (!types) throw new CellWriteError("The spreadsheet is missing its list of parts.");
    if (!types.includes(`PartName="/${CUSTOM_PART}"`)) zip.file("[Content_Types].xml", types.replace("</Types>", `<Override PartName="/${CUSTOM_PART}" ContentType="${CUSTOM_TYPE}"/></Types>`));
    const rels = await zip.file("_rels/.rels")?.async("string");
    if (!rels) throw new CellWriteError("The spreadsheet is missing its package relationships.");
    if (!rels.includes(CUSTOM_REL)) {
      const ids = [...rels.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]));
      zip.file("_rels/.rels", rels.replace("</Relationships>", `<Relationship Id="rId${Math.max(0, ...ids) + 1}" Type="${CUSTOM_REL}" Target="${CUSTOM_PART}"/></Relationships>`));
    }
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** The working copy id a workbook carries, or null: a file Excel or Google Sheets saved may have dropped it. */
export async function copyIdOf(zip: JSZip): Promise<string | null> {
  const xml = await zip.file(CUSTOM_PART)?.async("string");
  if (!xml) return null;
  const doc = parse(xml, CUSTOM_PART);
  const prop = elements(doc.documentElement!, "property").find((p) => p.getAttribute("name") === COPY_PROPERTY);
  const id = prop?.textContent?.trim() ?? "";
  return COPY_ID.test(id) ? id : null;
}
