import { spawn, spawnSync } from "node:child_process";
import { checkZip, DOCX_LIMITS } from "@/lib/ingest/zip-guard";

/**
 * Library-doc parser (WO-retrieve item 1). The 13.6 MB / 64.7 MB-XML doc OOM'd
 * `mammoth` on this machine, so `word/document.xml` is streamed through
 * `unzip -p` and walked with a tag-level scanner. Peak memory is one entry.
 *
 * Structure (docs/recon/library-structure-2026-09-22.md §1): a `Question`-styled
 * paragraph, then a 36-row two-column metadata table, then a blank paragraph,
 * then an `AnswerHeader` paragraph ("Response"), then unstyled paragraphs and
 * in-answer tables until the next `Question`. One orphan empty `AnswerHeader`
 * sits in the cover block before entry 1 and is skipped.
 */

export interface LibraryDocRecord {
  question_id: string;
  question: string;
  /** All 36 metadata rows, keyed by the verbatim row label. */
  metadata: Record<string, string>;
  /** Paragraphs and in-answer table rows joined with newlines. Images are `[image N]`. */
  answer: string;
  /** D-045: the relationship id of each image, in order: `[image N]` is `images[N - 1]`. */
  images: string[];
  /** The answer leans on its pictures: little text beside them, or text that points at them. */
  image_dependent: boolean;
}

// ------------------------------------------------------------- xml scanner

type XmlEvent =
  | { t: "open"; name: string; attrs: string }
  | { t: "close"; name: string }
  | { t: "text"; text: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXmlText(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** Index of the `>` that closes the tag starting at `from`, or -1. Respects quoted attributes. */
function tagEnd(buf: string, from: number): number {
  let quote = "";
  for (let i = from; i < buf.length; i++) {
    const c = buf[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ">") {
      return i;
    }
  }
  return -1;
}

const MAX_TOKEN_CHARS = 16 * 1024 * 1024;

/** Tag-level scan over a chunked XML stream. Handles tags split across chunks. */
export async function* xmlEvents(chunks: AsyncIterable<string | Buffer>): AsyncGenerator<XmlEvent> {
  let buf = "";
  let done = false;
  const iter = chunks[Symbol.asyncIterator]();
  while (!done || buf.length) {
    let cut = buf.indexOf("<");
    if (cut === -1 || tagEnd(buf, cut) === -1) {
      if (done) {
        if (buf.trim()) yield { t: "text", text: decodeXmlText(buf) };
        return;
      }
      // One text run or tag this long is not Word's; stop instead of growing without end (D-054).
      if (buf.length > MAX_TOKEN_CHARS) throw new Error("This Word file has a single piece of text too large to read.");
      const next = await iter.next();
      if (next.done) done = true;
      else buf += next.value.toString();
      continue;
    }
    if (cut > 0) {
      yield { t: "text", text: decodeXmlText(buf.slice(0, cut)) };
      buf = buf.slice(cut);
      cut = 0;
    }
    const end = tagEnd(buf, 0);
    const raw = buf.slice(1, end);
    buf = buf.slice(end + 1);
    if (raw.startsWith("?") || raw.startsWith("!")) continue;
    if (raw.startsWith("/")) {
      yield { t: "close", name: raw.slice(1).trim() };
      continue;
    }
    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const space = body.search(/\s/);
    const name = space === -1 ? body : body.slice(0, space);
    const attrs = space === -1 ? "" : body.slice(space + 1);
    yield { t: "open", name, attrs };
    if (selfClosing) yield { t: "close", name };
  }
}

function attr(attrs: string, key: string): string | undefined {
  const m = new RegExp(`${key}="([^"]*)"`).exec(attrs);
  return m ? decodeXmlText(m[1]) : undefined;
}

// ------------------------------------------------------------ list numbers

/**
 * List numbers and bullets (D-055). Word keeps a list's "1." or "a." out of the text: a paragraph
 * names a numbering definition (`w:numPr`, directly or through its style) and Word counts. The
 * export's numbered headers all share one definition, so Word would count them across the whole
 * file; an answer library restarts every list at each entry.
 */
interface ListLevel {
  fmt: string;
  text: string;
  start: number;
  style?: string;
}

export interface Numbering {
  /** numId -> its levels. */
  levels: Map<string, Map<number, ListLevel>>;
  /** Paragraph style -> the list it belongs to. */
  styles: Map<string, { numId: string; ilvl: number }>;
}

const val = (xml: string, tag: string) => new RegExp(`<${tag}\\b[^>]*\\bw:val="([^"]*)"`).exec(xml)?.[1];

/** Reads `word/numbering.xml` and `word/styles.xml`. Either may be empty. */
export function readNumbering(numberingXml: string, stylesXml: string): Numbering {
  const abstract = new Map<string, Map<number, ListLevel>>();
  for (const m of numberingXml.matchAll(/<w:abstractNum\b[^>]*\bw:abstractNumId="([^"]*)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const levels = new Map<number, ListLevel>();
    for (const l of m[2].matchAll(/<w:lvl\b[^>]*\bw:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      levels.set(Number(l[1]), { fmt: val(l[2], "w:numFmt") ?? "decimal", text: decodeXmlText(val(l[2], "w:lvlText") ?? ""), start: Number(val(l[2], "w:start") ?? 1), style: val(l[2], "w:pStyle") });
    }
    abstract.set(m[1], levels);
  }
  const levels = new Map<string, Map<number, ListLevel>>();
  for (const m of numberingXml.matchAll(/<w:num\b[^>]*\bw:numId="([^"]*)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const base = abstract.get(val(m[2], "w:abstractNumId") ?? "");
    if (!base) continue;
    const own = new Map(base);
    for (const o of m[2].matchAll(/<w:lvlOverride\b[^>]*\bw:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvlOverride>/g)) {
      const start = val(o[2], "w:startOverride");
      const lvl = own.get(Number(o[1]));
      if (start && lvl) own.set(Number(o[1]), { ...lvl, start: Number(start) });
    }
    levels.set(m[1], own);
  }
  const raw = new Map<string, { numId?: string; ilvl?: number; basedOn?: string }>();
  for (const m of stylesXml.matchAll(/<w:style\b[^>]*\bw:styleId="([^"]*)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const numPr = /<w:numPr>([\s\S]*?)<\/w:numPr>/.exec(m[2])?.[1] ?? "";
    const ilvl = val(numPr, "w:ilvl");
    raw.set(m[1], { numId: val(numPr, "w:numId"), ilvl: ilvl === undefined ? undefined : Number(ilvl), basedOn: val(m[2], "w:basedOn") });
  }
  const styles = new Map<string, { numId: string; ilvl: number }>();
  for (const id of raw.keys()) {
    let s = raw.get(id);
    for (let hops = 0; s && s.numId === undefined && s.basedOn && hops < 10; hops++) s = raw.get(s.basedOn);
    if (!s?.numId || s.numId === "0") continue;
    // A style's level is its own ilvl, else the level that names the style, else the first.
    const byStyle = [...(levels.get(s.numId) ?? new Map<number, ListLevel>())].find(([, l]) => l.style === id)?.[0];
    styles.set(id, { numId: s.numId, ilvl: raw.get(id)?.ilvl ?? byStyle ?? 0 });
  }
  return { levels, styles };
}

const ROMAN: Array<[number, string]> = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
function roman(n: number): string {
  let out = "";
  for (const [v, s] of ROMAN) for (; n >= v; n -= v) out += s;
  return out;
}
function letters(n: number): string {
  // Word's a..z, then aa..zz.
  const c = String.fromCharCode(97 + ((n - 1) % 26));
  return c.repeat(Math.floor((n - 1) / 26) + 1);
}
function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case "lowerLetter":
      return letters(n);
    case "upperLetter":
      return letters(n).toUpperCase();
    case "lowerRoman":
      return roman(n);
    case "upperRoman":
      return roman(n).toUpperCase();
    case "decimalZero":
      return String(n).padStart(2, "0");
    case "none":
      return "";
    default:
      return String(n);
  }
}

/** Counts list items through one Word file. `reset` starts every list again (a new entry). */
export class ListCounter {
  private counts = new Map<string, number[]>();
  constructor(private numbering: Numbering) {}

  reset(): void {
    this.counts.clear();
  }

  /** The paragraph's marker ("1.", "a.", "•") and level, or null when it is not in a list. */
  marker(style: string, direct: { numId?: string; ilvl?: number }): { text: string; ilvl: number } | null {
    const fromStyle = this.numbering.styles.get(style);
    const numId = direct.numId ?? fromStyle?.numId;
    if (!numId || numId === "0") return null;
    const levels = this.numbering.levels.get(numId);
    if (!levels) return null;
    const ilvl = direct.ilvl ?? (direct.numId === undefined ? fromStyle?.ilvl : undefined) ?? 0;
    const lvl = levels.get(ilvl);
    if (!lvl) return null;
    if (lvl.fmt === "bullet") return { text: "•", ilvl };
    const counts = this.counts.get(numId) ?? [];
    counts[ilvl] = (counts[ilvl] ?? lvl.start - 1) + 1;
    counts.length = ilvl + 1; // a deeper list starts again under each new item
    this.counts.set(numId, counts);
    const text = lvl.text.replace(/%(\d)/g, (_, d: string) => {
      const k = Number(d) - 1;
      const l = levels.get(k);
      return formatNumber(counts[k] ?? l?.start ?? 1, l?.fmt ?? "decimal");
    });
    return text.trim() ? { text: text.trim(), ilvl } : null;
  }
}

/** One Word file's list definitions, or none when it has no numbering part. */
export function docxNumbering(docxPath: string): Numbering {
  const part = (entry: string) => {
    const r = spawnSync("unzip", ["-p", docxPath, entry], { maxBuffer: 32 * 1024 * 1024 });
    return r.status === 0 ? r.stdout.toString("utf8") : "";
  };
  return readNumbering(part("word/numbering.xml"), part("word/styles.xml"));
}

// ------------------------------------------------------------ links

/** External link targets from `word/_rels/document.xml.rels`: relationship id -> url. */
export function readLinks(relsXml: string): Map<string, string> {
  const links = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const id = attr(m[1], "Id");
    const target = attr(m[1], "Target");
    if (id && target && attr(m[1], "TargetMode") === "External") links.set(id, target.trim());
  }
  return links;
}

/** One Word file's link targets, or none when it has no relationships part. */
export function docxLinks(docxPath: string): Map<string, string> {
  const r = spawnSync("unzip", ["-p", docxPath, "word/_rels/document.xml.rels"], { maxBuffer: 32 * 1024 * 1024 });
  return readLinks(r.status === 0 ? r.stdout.toString("utf8") : "");
}

/** The target of a HYPERLINK field code, or undefined for an internal (bookmark) link. */
export function fieldLinkTarget(instr: string): string | undefined {
  const m = /^\s*HYPERLINK\b([\s\S]*)$/i.exec(instr);
  if (!m) return undefined;
  const tokens = [...m[1].matchAll(/"([^"]*)"|(\S+)/g)].map((t) => ({ quoted: t[1] !== undefined, v: t[1] ?? t[2] }));
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t.quoted && /^\\[a-z]$/i.test(t.v)) {
      // A bookmark (l), tooltip (o) or frame (t) switch takes an argument; none of them is the target.
      if (/^\\[lot]$/i.test(t.v)) i++;
      continue;
    }
    return t.v.trim() || undefined;
  }
  return undefined;
}

const sameUrl = (a: string, b: string) => {
  const norm = (s: string) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return norm(a) === norm(b);
};

/**
 * A link's text with its target after it, `text (url)`, so the address survives as plain text.
 * Left alone when the text is empty or already is the target. A mail link shows its address;
 * when that differs from the address on the page, both stay so a person can see the mismatch.
 */
export function withLinkTarget(text: string, url: string): string {
  const shown = text.trim();
  if (!shown || !url) return text;
  let mail: string | null = null;
  if (/^mailto:/i.test(url)) {
    const raw = url.slice(7).split("?")[0];
    try {
      mail = decodeURIComponent(raw).trim();
    } catch {
      mail = raw.trim();
    }
  }
  if (mail !== null ? !mail || mail.toLowerCase() === shown.toLowerCase() : sameUrl(shown, url)) return text;
  const tail = /\s*$/.exec(text)![0];
  return `${text.slice(0, text.length - tail.length)} (${mail ?? url})${tail}`;
}

// ------------------------------------------------------------ clean text

/** Symbol-font characters Word draws as marks: a check in a capability matrix reads as "ü" without this. */
const WINGDINGS: Record<string, string> = { "\u00fc": "✓", "\u00fb": "✗", "\u00fd": "☒", "\u00fe": "☑", "\u00a8": "☐", "\u00a7": "▪", "\u00d8": "➢", l: "•", n: "■", o: "□", q: "☐" };
const SYMBOL: Record<string, string> = { "\u00b7": "•" };
function symbolText(text: string, font: string): string {
  const map = /Wingdings/i.test(font) ? WINGDINGS : /Symbol/i.test(font) ? SYMBOL : null;
  // Word may also store the glyph in the private-use range (U+F0xx).
  return map ? [...text].map((c) => map[String.fromCharCode(c.charCodeAt(0) & 0xff)] ?? c).join("") : text;
}
/** Characters that break search without showing: ligatures read as one letter, zero-width marks, soft hyphens. */
const LIGATURES: Record<string, string> = { "\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl" };
export const cleanRunText = (text: string) => text.replace(/[\ufb00-\ufb04]/g, (c) => LIGATURES[c]).replace(/[\u200b\u200c\u200e\u200f\u00ad\ufeff]/g, "");

// ------------------------------------------------------- body children

export type BodyChild =
  | { kind: "p"; style: string; text: string; image: boolean; images: string[]; list?: { text: string; ilvl: number } | null }
  /** `rows` keeps each cell's paragraphs on their own lines (the metadata table reads them so);
   * `cells` is the same table as an answer shows it, one line per row. */
  | { kind: "tbl"; rows: string[][]; cells?: string[][]; images?: string[] };

/** A list item inside a cell keeps its marker. */
const marked = (text: string, list: { text: string; ilvl: number } | null | undefined) => (list && text ? `${list.text} ${text}` : text);

/**
 * A cell as one line of its row: its paragraphs and line breaks joined with "; ", or a space
 * after a colon, a full stop or before a list item, so a row still lines up with its header.
 */
export function cellLine(paras: string[]): string {
  const parts = paras.flatMap((p) => p.split("\n")).map((p) => p.trim()).filter(Boolean);
  let out = "";
  for (const part of parts) {
    if (!out) out = part;
    else out += /[.:;!?,]$/.test(out) || /^(?:•|\(?[0-9a-zA-Z]{1,4}[.)])\s/.test(part) ? ` ${part}` : `; ${part}`;
  }
  return out;
}

/** A cell continuing a vertical merge repeats the cell above when it is this short, else reads "(as above)". */
export const MERGED_REPEAT_MAX = 120;

/**
 * Top-level `<w:body>` children in document order. Paragraphs nested in table
 * cells are folded into their cell, never emitted on their own. A table inside a
 * cell folds into that cell as one line per inner row, its cells joined with ", ".
 * `links` maps relationship ids to link targets (docxLinks), which follow the link text.
 */
export async function* bodyChildren(events: AsyncIterable<XmlEvent>, lists?: ListCounter, links?: ReadonlyMap<string, string>): AsyncGenerator<BodyChild> {
  let tblDepth = 0;
  // Paragraph in progress (top level, or inside a cell).
  let p: { style: string; text: string; image: boolean; images: string[]; numId?: string; ilvl?: number } | null = null;
  let inText = false;
  let inNumPr = false;
  // The run in progress and its font, for Wingdings and Symbol glyphs.
  let inRun = false;
  let runFont = "";
  // Table in progress: rows -> cells -> paragraph texts.
  let rows: string[][] = [];
  let answerRows: string[][] = [];
  let cells: string[] = [];
  let answerCells: string[] = [];
  let cellParas: string[] = [];
  let cellMarked: string[] = [];
  let span = 1;
  // Image ids seen in the table in progress, in order; they ride on the table child.
  let tblImages: string[] = [];
  // Vertical merges: the cell in progress starts or continues one; the answer text of the
  // last cell to start a column, by column index, is what a continuing cell repeats.
  let vMerge: "none" | "restart" | "continue" = "none";
  let above = new Map<number, string>();
  // Tables inside a cell, innermost last: the inner cell's paragraphs, the row's cells, the rows as lines.
  const inner: Array<{ paras: string[]; cells: string[]; lines: string[] }> = [];
  // Links in progress: a `w:hyperlink` element, and field codes (a HYPERLINK field's result is the link text).
  let link: { url: string | undefined; start: number } | null = null;
  const fields: Array<{ instr: string; url?: string; start: number; simple?: boolean }> = [];
  let inInstr = false;
  const endLink = (url: string | undefined, start: number) => {
    if (p && url && start <= p.text.length) p.text = p.text.slice(0, start) + withLinkTarget(p.text.slice(start), url);
  };

  for await (const ev of events) {
    if (ev.t === "text") {
      if (inText && p) p.text += symbolText(ev.text, runFont);
      else if (inInstr && fields.length) fields[fields.length - 1].instr += ev.text;
      continue;
    }
    if (ev.t === "open") {
      switch (ev.name) {
        case "w:tbl":
          tblDepth++;
          if (tblDepth === 1) {
            rows = [];
            answerRows = [];
            tblImages = [];
            above = new Map();
          } else inner.push({ paras: [], cells: [], lines: [] });
          break;
        case "w:tr":
          if (tblDepth === 1) {
            cells = [];
            answerCells = [];
          } else if (inner.length) inner[inner.length - 1].cells = [];
          break;
        case "w:tc":
          if (tblDepth === 1) {
            cellParas = [];
            cellMarked = [];
            span = 1;
            vMerge = "none";
          } else if (inner.length) inner[inner.length - 1].paras = [];
          break;
        case "w:gridSpan":
          if (tblDepth === 1 && !p) span = Math.min(20, Math.max(1, Number(attr(ev.attrs, "w:val")) || 1));
          break;
        case "w:vMerge":
          if (tblDepth === 1 && !p) vMerge = attr(ev.attrs, "w:val") === "restart" ? "restart" : "continue";
          break;
        case "w:hyperlink":
          // A `w:anchor` link goes to a place in this document; only an external target is kept.
          link = { url: links?.get(attr(ev.attrs, "r:id") ?? ""), start: p?.text.length ?? 0 };
          break;
        case "w:fldSimple":
          fields.push({ instr: "", url: fieldLinkTarget(attr(ev.attrs, "w:instr") ?? ""), start: p?.text.length ?? 0, simple: true });
          break;
        case "w:fldChar": {
          const type = attr(ev.attrs, "w:fldCharType");
          if (type === "begin") fields.push({ instr: "", start: 0 });
          else if (type === "separate" && fields.length) {
            const f = fields[fields.length - 1];
            f.url = fieldLinkTarget(f.instr);
            f.start = p?.text.length ?? 0;
          } else if (type === "end") {
            const f = fields.pop();
            if (f) endLink(f.url, f.start);
          }
          break;
        }
        case "w:instrText":
          inInstr = true;
          break;
        case "w:p":
          p = { style: "Normal", text: "", image: false, images: [] };
          break;
        case "w:pStyle":
          if (p) p.style = attr(ev.attrs, "w:val") ?? p.style;
          break;
        case "w:numPr":
          inNumPr = true;
          break;
        case "w:numId":
          if (p && inNumPr) p.numId = attr(ev.attrs, "w:val");
          break;
        case "w:ilvl":
          if (p && inNumPr) p.ilvl = Number(attr(ev.attrs, "w:val")) || 0;
          break;
        case "w:r":
          inRun = true;
          runFont = "";
          break;
        case "w:rFonts":
          if (inRun) runFont = `${attr(ev.attrs, "w:ascii") ?? ""} ${attr(ev.attrs, "w:hAnsi") ?? ""}`;
          break;
        case "w:sym": {
          const code = parseInt(attr(ev.attrs, "w:char") ?? "", 16);
          if (p && Number.isFinite(code)) p.text += symbolText(String.fromCharCode(code), attr(ev.attrs, "w:font") ?? "");
          break;
        }
        case "w:t":
          inText = true;
          break;
        case "w:br":
        case "w:cr":
          if (p) p.text += "\n";
          break;
        case "w:tab":
          if (p) p.text += " ";
          break;
        case "w:drawing":
        case "w:pict":
          if (p) p.image = true;
          break;
        case "a:blip":
        case "v:imagedata": {
          const id = attr(ev.attrs, ev.name === "a:blip" ? "r:embed" : "r:id");
          if (p && id) p.images.push(id);
          break;
        }
      }
      continue;
    }
    switch (ev.name) {
      case "w:t":
        inText = false;
        break;
      case "w:instrText":
        inInstr = false;
        break;
      case "w:hyperlink":
        if (link) endLink(link.url, link.start);
        link = null;
        break;
      case "w:fldSimple": {
        const f = fields[fields.length - 1];
        if (f?.simple) {
          fields.pop();
          endLink(f.url, f.start);
        }
        break;
      }
      case "w:numPr":
        inNumPr = false;
        break;
      case "w:r":
        inRun = false;
        runFont = "";
        break;
      case "w:p":
        if (p) {
          const text = cleanRunText(p.text);
          const list = lists ? lists.marker(p.style, { numId: p.numId, ilvl: p.ilvl }) : null;
          if (tblDepth === 0) yield { kind: "p", style: p.style, text, image: p.image, images: p.images, list };
          else {
            // An image in a cell keeps its place as `[image]`; the table numbers it on the way out.
            const marks = p.images.map(() => "[image]").join(" ");
            const line = [marked(text.trim(), list), marks].filter(Boolean).join(" ");
            if (inner.length) inner[inner.length - 1].paras.push(line);
            else {
              cellParas.push([text, marks].filter(Boolean).join(" "));
              cellMarked.push(line);
            }
            tblImages.push(...p.images);
          }
          p = null;
        }
        break;
      case "w:tc":
        if (tblDepth === 1) {
          const col = answerCells.length;
          let line = cellLine(cellMarked);
          if (vMerge === "continue") {
            // Word leaves a continuing cell blank; the row keeps the value it shares with the cell above.
            const prev = above.get(col) ?? "";
            const again = prev.replace(/\[image\]/g, "").replace(/\s+/g, " ").trim();
            line = prev && (!again || again.length > MERGED_REPEAT_MAX) ? "(as above)" : again;
            cells.push("");
          } else {
            above.set(col, line);
            cells.push(cellParas.join("\n").trim());
          }
          answerCells.push(line);
          // A cell merged across columns keeps the columns after it under their headers.
          for (let i = 1; i < span; i++) answerCells.push("");
        } else if (inner.length) {
          const t = inner[inner.length - 1];
          t.cells.push(cellLine(t.paras));
        }
        break;
      case "w:tr":
        if (tblDepth === 1) {
          rows.push(cells);
          answerRows.push(answerCells);
        } else if (inner.length) {
          const t = inner[inner.length - 1];
          const line = t.cells.filter(Boolean).join(", ");
          if (line) t.lines.push(line);
        }
        break;
      case "w:tbl":
        if (tblDepth === 1) yield { kind: "tbl", rows, cells: answerRows, images: tblImages };
        else {
          // An inner table's rows become lines of the cell that holds it.
          const t = inner.pop();
          if (t && inner.length) inner[inner.length - 1].paras.push(...t.lines);
          else if (t) {
            cellParas.push(...t.lines);
            cellMarked.push(...t.lines);
          }
        }
        tblDepth--;
        break;
    }
  }
}

// ------------------------------------------------------------- entries

function tableText(rows: string[][]): string {
  return rows.map((r) => r.join(" | ")).join("\n");
}

/**
 * Question paragraph styles. The 2025 "used 3x" export styles each question `Question`; the
 * 2026-09 full Responsive export (Neil's "Set 1/Set 2" files) uses the TSI template's
 * `TSIQuestionwithoutNumber`. Either way a question is only a new entry when the metadata
 * table with a "Question Id" row follows it; otherwise the paragraph belongs to the answer.
 */
const QUESTION_STYLES = new Set(["Question", "TSIQuestionwithoutNumber"]);
const isMetadataTable = (child: BodyChild) => child.kind === "tbl" && child.rows.some((r) => r[0]?.trim() === "Question Id");

/**
 * Answer text for one paragraph: list items keep their number or bullet so lists still read as
 * lists. Each image becomes `[image N]`, numbered through `images`, which collects the ids for the record.
 */
export function paragraphText(child: Extract<BodyChild, { kind: "p" }>, images: string[]): string | null {
  const text = child.text.trim();
  const marks = child.images.map((id) => `[image ${images.push(id)}]`).join(" ");
  if (!text) return marks || (child.image ? "[image]" : null);
  const bulletStyle = /Bullet/i.test(child.style);
  const indent = "  ".repeat(Math.max(child.list?.ilvl ?? 0, bulletStyle && /2$/.test(child.style) ? 1 : 0));
  const line = child.list ? `${indent}${child.list.text} ${text}` : bulletStyle ? `${indent}• ${text}` : text;
  return marks ? `${line}\n${marks}` : line;
}

/** A table's rows, one line each, with each cell's `[image]` numbered in order. */
export function tableAnswerText(child: Extract<BodyChild, { kind: "tbl" }>, images: string[]): string {
  const ids = [...(child.images ?? [])];
  const rows = child.cells ?? child.rows.map((r) => r.map((c) => cellLine([c])));
  return tableText(rows).replace(/\[image\]/g, () => {
    const id = ids.shift();
    return id ? `[image ${images.push(id)}]` : "[image]";
  });
}

/** Words that point a reader at a picture. */
const PICTURE_POINTER =
  /\b(?:see (?:below|above)|see the (?:image|picture|diagram|chart|figure|screenshot)s?|(?:diagram|chart|image|picture|figure) (?:below|above)|screenshots?|shown (?:below|above|here)|as shown|the following (?:image|picture|diagram|chart|table|figure|screenshot)s?)\b/i;
/** Below this many characters beside its pictures, an answer is mostly its pictures. */
export const IMAGE_ANSWER_MIN_TEXT = 120;

/** An answer with pictures that has little text of its own, or text that points at them. */
export function imageDependent(answer: string, imageCount: number): boolean {
  if (!imageCount) return false;
  const words = answer.replace(/\[image(?: \d+)?\]/g, " ").replace(/\s+/g, " ").trim();
  return words.length < IMAGE_ANSWER_MIN_TEXT || PICTURE_POINTER.test(words);
}

/** Assembles records from the body-child stream. */
export async function* parseLibraryEntries(children: AsyncIterable<BodyChild>, lists?: ListCounter): AsyncGenerator<LibraryDocRecord> {
  let rec: LibraryDocRecord | null = null;
  let inAnswer = false;
  const parts: string[] = [];
  // A question-styled paragraph waits for the next child to say whether it opens an entry.
  let pending: Extract<BodyChild, { kind: "p" }> | null = null;

  const flush = (): LibraryDocRecord | null => {
    if (!rec) return null;
    rec.answer = parts.join("\n").trim();
    rec.image_dependent = imageDependent(rec.answer, rec.images.length);
    return rec;
  };

  for await (const child of children) {
    if (pending) {
      const q = pending;
      pending = null;
      if (isMetadataTable(child) && child.kind === "tbl") {
        const prev = flush();
        if (prev) yield prev;
        parts.length = 0;
        rec = { question_id: "", question: q.text.trim(), metadata: {}, answer: "", images: [], image_dependent: false };
        for (const row of child.rows) {
          if (row.length >= 2 && row[0]) rec.metadata[row[0].trim()] = row[1] ?? "";
        }
        rec.question_id = rec.metadata["Question Id"] ?? "";
        inAnswer = false;
        // The paragraphs after this table are read only once this entry is open.
        lists?.reset();
        continue;
      }
      if (rec && inAnswer) {
        const t = paragraphText(q, rec.images);
        if (t) parts.push(t);
      }
    }
    if (child.kind === "p" && QUESTION_STYLES.has(child.style)) {
      pending = child;
      continue;
    }
    if (!rec) continue; // cover block, including the orphan empty AnswerHeader
    if (child.kind === "tbl") {
      if (inAnswer) parts.push(tableAnswerText(child, rec.images));
      continue;
    }
    if (child.style === "AnswerHeader") {
      inAnswer = true;
      continue;
    }
    if (!inAnswer) continue;
    const t = paragraphText(child, rec.images);
    if (t) parts.push(t);
  }
  if (pending && rec && inAnswer) {
    const t = paragraphText(pending, rec.images);
    if (t) parts.push(t);
  }
  const last = flush();
  if (last) yield last;
}

/** Parses a raw `word/document.xml` string, with the file's list definitions and link targets when given. Used by the tests. */
export function parseLibraryDocXml(xml: string, numbering?: Numbering, links?: ReadonlyMap<string, string>): AsyncGenerator<LibraryDocRecord> {
  async function* one() {
    yield xml;
  }
  const lists = numbering ? new ListCounter(numbering) : undefined;
  return parseLibraryEntries(bodyChildren(xmlEvents(one()), lists, links), lists);
}

/** Streams `word/document.xml` out of the .docx through `unzip -p`. */
export async function* parseLibraryDoc(docxPath: string): AsyncGenerator<LibraryDocRecord> {
  // D-054: measured before unzip streams it, so a zip bomb is refused, not read for minutes.
  checkZip(docxPath, DOCX_LIMITS, "This Word file");
  const lists = new ListCounter(docxNumbering(docxPath));
  const links = docxLinks(docxPath);
  const child = spawn("unzip", ["-p", docxPath, "word/document.xml"], { stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  exited.catch(() => undefined); // awaited below; this only keeps an early spawn error from going unhandled
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => void (stderr.length < 2000 && (stderr += d)));
  child.stdout.setEncoding("utf8");
  yield* parseLibraryEntries(bodyChildren(xmlEvents(child.stdout), lists, links), lists);
  // A truncated or unreadable file ends the stream early; its entries must not read as the whole export.
  const code = await exited;
  if (code !== 0) throw new Error(`Could not read ${docxPath} (unzip exit ${code}): ${stderr.trim().slice(0, 300) || "no detail"}`);
}
