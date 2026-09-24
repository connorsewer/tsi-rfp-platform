import { spawn } from "node:child_process";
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

// ------------------------------------------------------- body children

export type BodyChild =
  | { kind: "p"; style: string; text: string; image: boolean; images: string[] }
  | { kind: "tbl"; rows: string[][]; images?: string[] };

/**
 * Top-level `<w:body>` children in document order. Paragraphs nested in table
 * cells are folded into their cell, never emitted on their own.
 */
export async function* bodyChildren(events: AsyncIterable<XmlEvent>): AsyncGenerator<BodyChild> {
  let tblDepth = 0;
  // Paragraph in progress (top level, or inside a cell).
  let p: { style: string; text: string; image: boolean; images: string[] } | null = null;
  let inText = false;
  // Table in progress: rows -> cells -> paragraph texts.
  let rows: string[][] = [];
  let cells: string[] = [];
  let cellParas: string[] = [];
  // Image ids seen in the table in progress, in order; they ride on the table child.
  let tblImages: string[] = [];

  for await (const ev of events) {
    if (ev.t === "text") {
      if (inText && p) p.text += ev.text;
      continue;
    }
    if (ev.t === "open") {
      switch (ev.name) {
        case "w:tbl":
          tblDepth++;
          if (tblDepth === 1) {
            rows = [];
            tblImages = [];
          }
          break;
        case "w:tr":
          if (tblDepth === 1) cells = [];
          break;
        case "w:tc":
          if (tblDepth === 1) cellParas = [];
          break;
        case "w:p":
          p = { style: "Normal", text: "", image: false, images: [] };
          break;
        case "w:pStyle":
          if (p) p.style = attr(ev.attrs, "w:val") ?? p.style;
          break;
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
      case "w:p":
        if (p) {
          if (tblDepth === 0) yield { kind: "p", ...p };
          else {
            // An image in a cell keeps its place as `[image]`; the table numbers it on the way out.
            const marks = p.images.map(() => "[image]").join(" ");
            if (tblDepth === 1) {
              cellParas.push([p.text, marks].filter(Boolean).join(" "));
              tblImages.push(...p.images);
            }
          }
          p = null;
        }
        break;
      case "w:tc":
        if (tblDepth === 1) cells.push(cellParas.join("\n").trim());
        break;
      case "w:tr":
        if (tblDepth === 1) rows.push(cells);
        break;
      case "w:tbl":
        if (tblDepth === 1) yield { kind: "tbl", rows, images: tblImages };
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
 * Answer text for one paragraph: bullets keep a marker so lists still read as lists. Each image
 * becomes `[image N]`, numbered through `images`, which collects the ids for the record.
 */
function paragraphText(child: Extract<BodyChild, { kind: "p" }>, images: string[]): string | null {
  const text = child.text.trim();
  const marks = child.images.map((id) => `[image ${images.push(id)}]`).join(" ");
  if (!text) return marks || (child.image ? "[image]" : null);
  const line = /Bullet/i.test(child.style) ? `${/2$/.test(child.style) ? "  " : ""}• ${text}` : text;
  return marks ? `${line}\n${marks}` : line;
}

/** A table's rows, with each cell's `[image]` numbered in order. */
function tableAnswerText(child: Extract<BodyChild, { kind: "tbl" }>, images: string[]): string {
  const ids = [...(child.images ?? [])];
  return tableText(child.rows).replace(/\[image\]/g, () => {
    const id = ids.shift();
    return id ? `[image ${images.push(id)}]` : "[image]";
  });
}

/** Assembles records from the body-child stream. */
export async function* parseLibraryEntries(children: AsyncIterable<BodyChild>): AsyncGenerator<LibraryDocRecord> {
  let rec: LibraryDocRecord | null = null;
  let inAnswer = false;
  const parts: string[] = [];
  // A question-styled paragraph waits for the next child to say whether it opens an entry.
  let pending: Extract<BodyChild, { kind: "p" }> | null = null;

  const flush = (): LibraryDocRecord | null => {
    if (!rec) return null;
    rec.answer = parts.join("\n").trim();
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
        rec = { question_id: "", question: q.text.trim(), metadata: {}, answer: "", images: [] };
        for (const row of child.rows) {
          if (row.length >= 2 && row[0]) rec.metadata[row[0].trim()] = row[1] ?? "";
        }
        rec.question_id = rec.metadata["Question Id"] ?? "";
        inAnswer = false;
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

/** Parses a raw `word/document.xml` string. Used by the tests. */
export function parseLibraryDocXml(xml: string): AsyncGenerator<LibraryDocRecord> {
  async function* one() {
    yield xml;
  }
  return parseLibraryEntries(bodyChildren(xmlEvents(one())));
}

/** Streams `word/document.xml` out of the .docx through `unzip -p`. */
export async function* parseLibraryDoc(docxPath: string): AsyncGenerator<LibraryDocRecord> {
  // D-054: measured before unzip streams it, so a zip bomb is refused, not read for minutes.
  checkZip(docxPath, DOCX_LIMITS, "This Word file");
  const child = spawn("unzip", ["-p", docxPath, "word/document.xml"], { stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  yield* parseLibraryEntries(bodyChildren(xmlEvents(child.stdout)));
}
