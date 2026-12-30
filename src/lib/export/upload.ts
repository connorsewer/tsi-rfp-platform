import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { and, desc, eq, isNull } from "drizzle-orm";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { content_item_versions, content_items, document_imports, proposed_changes, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { commentsFromWord, type FromWordCounts } from "@/lib/comments/word";
import { batch, propose, proposedBefore, type Proposal } from "@/lib/changes/proposed";
import { txDb } from "@/lib/domain/tx";
import { headingLevel, headingStyle, PARAGRAPH_STYLES, parseBlocks, spansToMd, tableMd, type Block, type HeadingLevel, type Span } from "@/lib/text/rich";
import { CHARACTER_STYLES } from "@/lib/export/styles/offered";
import { fromRuns } from "@/lib/text/table-spans";
import { normalizeText, parseFieldTag, parseTag, restoreMarkers, textForMode, type FieldTag, type Tag } from "./word-tags";
import { lineFromWord, printedClient } from "./proposal/build";
import { isWordField, LETTER_OUTSIDE, withClient } from "./proposal/word-fields";
import { checkZip, ROUND_TRIP_LIMITS } from "@/lib/ingest/zip-guard";
import { recordEvent } from "@/lib/domain/events";
import { appWords, readWordExtras, type WordComment } from "./word-extras";
import { figureOfAlt } from "@/lib/exhibits/figure-files";
import { withoutFigures } from "@/lib/exhibits/figures";
import { picturesToDecide, recordPictures } from "@/lib/exhibits/word-pictures";
import { rfpRefusal } from "@/lib/actions/rfp-gate";

/**
 * An edited Word document coming back. Each tagged content control is read as it would
 * print with every tracked change accepted, compared with the version it was exported
 * from, and kept as a proposed change when the words differ. Nothing changes an answer
 * or an entry until a person accepts it; accepting writes the next version, so the
 * history keeps the words from before the document came back.
 */

export interface ReadItem<T extends Tag | FieldTag = Tag> {
  /** An answer's or entry's tag, or (D-277) a line of the branded proposal's. */
  tag: T;
  text: string;
  /** Authors of tracked insertions and deletions inside the control. */
  authors: string[];
  /** D-233: the pictures inside the control, in order, each with where it stands among the words. */
  pictures: WordPicture[];
  /** D-460: pictures and charts in the box Signet cannot show in an answer. */
  unshown: number;
  /** D-653: paragraphs in a Word style Signet does not keep, read as Body text. */
  restyled: number;
}

/** A picture in an answer's box: the graphic its alt text names, if any, its part in the file, and its fingerprint. */
export interface WordPicture {
  exhibit_id: string | null;
  /** Its part in the file: "word/media/image3.png". */
  media: string;
  sha256: string;
  /** How many paragraphs of words stand before it in the box. */
  after: number;
  name: string | null;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

type XNode = { nodeType: number; nodeName: string; localName?: string | null; namespaceURI?: string | null; childNodes: ArrayLike<XNode>; parentNode?: XNode | null; nextSibling?: XNode | null; getAttributeNS?(ns: string, n: string): string; getAttribute?(n: string): string | null; data?: string };

const isW = (n: XNode, name: string) => n.nodeType === 1 && n.localName === name && n.namespaceURI === W;
const attr = (n: XNode, name: string) => n.getAttributeNS?.(W, name) || n.getAttribute?.(`w:${name}`) || "";
const children = (n: XNode) => Array.from(n.childNodes);

/**
 * Paragraph text with tracked changes accepted: insertions in, deletions and field codes out.
 * D-060: a run set in bold or italic comes back as **bold** or *italic*, the marks word.ts wrote.
 * D-653: a run in a TSI word style (Dark Blue, Light Blue) comes back with its mark.
 */
function paragraphText(p: XNode, authors: Set<string>): string {
  const spans: Span[] = [];
  const on = (rPr: XNode | undefined, name: string) => {
    const el = rPr && children(rPr).find((c) => isW(c, name));
    return !!el && !["0", "false", "none"].includes(attr(el, "val"));
  };
  const walk = (n: XNode, marks: Omit<Span, "text">) => {
    for (const c of children(n)) {
      if (c.nodeType !== 1) continue;
      if (isW(c, "ins") || isW(c, "del")) {
        const who = attr(c, "author");
        if (who) authors.add(who);
      }
      if (isW(c, "del") || isW(c, "delText") || isW(c, "instrText") || isW(c, "pPr") || isW(c, "rPr")) continue;
      if (isW(c, "r")) {
        const rPr = children(c).find((x) => isW(x, "rPr"));
        const style = rPr && children(rPr).find((x) => isW(x, "rStyle"));
        const run = style ? CHARACTER_STYLES.find((cs) => cs.word === attr(style, "val"))?.id : undefined;
        walk(c, { bold: on(rPr, "b"), italic: on(rPr, "i"), ...(run ? { run } : {}) });
      } else if (isW(c, "t")) spans.push({ text: children(c).map((t) => t.data ?? "").join(""), ...marks });
      else if (isW(c, "tab")) spans.push({ text: "\t", ...marks });
      else if (isW(c, "br") || isW(c, "cr")) spans.push({ text: "\n" });
      else walk(c, marks);
    }
  };
  walk(p, {});
  return spansToMd(spans);
}

/** A picture anywhere under a node: a DrawingML drawing or a legacy VML one. */
function hasPicture(n: XNode): boolean {
  return children(n).some((c) => c.nodeType === 1 && (isW(c, "drawing") || isW(c, "pict") || hasPicture(c)));
}

/** Every element under a node with this local name, in document order, whatever its namespace. */
function under(n: XNode, local: string, acc: XNode[] = []): XNode[] {
  for (const c of children(n)) {
    if (c.nodeType !== 1) continue;
    if (c.localName === local) acc.push(c);
    under(c, local, acc);
  }
  return acc;
}

const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** The document's relationships: id to the part it points at, under word/. */
async function relsOf(zip: JSZip): Promise<Map<string, string>> {
  const xml = await zip.file("word/_rels/document.xml.rels")?.async("string");
  const out = new Map<string, string>();
  if (!xml) return out;
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && target && !/TargetMode="External"/.test(m[0])) out.set(id, path.posix.normalize(path.posix.join("word", target.replace(/^\//, "../"))));
  }
  return out;
}

/** D-460: the picture types an answer can show (D-233); Word also keeps EMF, WMF, GIF, TIFF and BMP. */
const SHOWN = /\.(png|jpe?g)$/i;

/** The nearest element named `local` above a node: a picture's own drawing or pict, not one around it. */
function nearest(n: XNode, local: string): XNode | null {
  for (let p = n.parentNode as XNode | null; p; p = p.parentNode as XNode | null) if (p.nodeType === 1 && p.localName === local) return p;
  return null;
}

/** What a drawing or pict holds itself, leaving out what a text box inside it holds (that one is read on its own). */
const own = (container: XNode, local: string, kind: string) => under(container, local).filter((n) => nearest(n, kind) === container);

/** True inside `mc:Fallback`: the copy Word keeps for an old reader of a drawing already read from `mc:Choice`. */
function inFallback(n: XNode): boolean {
  for (let p = n.parentNode as XNode | null; p; p = p.parentNode as XNode | null) if (p.nodeType === 1 && p.localName === "Fallback") return true;
  return false;
}

/**
 * D-233, D-460: the pictures in a box, each with the graphic its alt text names (word.ts and fill.ts
 * write it), its part, the sha256 of its bytes, and how many paragraphs of words stand before it.
 * A DrawingML picture and a legacy VML one (`w:pict`, `v:imagedata`) both count. `unshown` counts
 * what Signet cannot show in an answer: a picture of another type, a Word chart, a SmartArt drawing.
 */
async function picturesIn(content: XNode, zip: JSZip, rels: Map<string, string>): Promise<{ pictures: WordPicture[]; unshown: number }> {
  const out: WordPicture[] = [];
  let unshown = 0;
  let words = 0;
  let inList = false;
  const take = async (embed: string, alt: string, name: string | null) => {
    const media = rels.get(embed);
    const bytes = media ? await zip.file(media)?.async("nodebuffer") : undefined;
    if (!media || !bytes) return;
    if (!SHOWN.test(media)) return void unshown++;
    out.push({ exhibit_id: figureOfAlt(alt), media, sha256: createHash("sha256").update(bytes).digest("hex"), after: words, name });
  };
  for (const p of paragraphs(content)) {
    for (const d of under(p, "drawing")) {
      if (inFallback(d)) continue;
      const docPr = own(d, "docPr", "drawing")[0];
      const blip = own(d, "blip", "drawing")[0];
      if (!blip) {
        if (own(d, "chart", "drawing").length || own(d, "relIds", "drawing").length) unshown++;
        continue;
      }
      const alt = `${docPr?.getAttribute?.("descr") ?? ""} ${docPr?.getAttribute?.("title") ?? ""}`;
      await take(blip.getAttributeNS?.(R, "embed") || blip.getAttribute?.("r:embed") || "", alt, docPr?.getAttribute?.("name") || null);
    }
    for (const v of under(p, "pict")) {
      if (inFallback(v)) continue;
      const data = own(v, "imagedata", "pict")[0];
      const shape = own(v, "shape", "pict")[0];
      if (!data) continue;
      await take(data.getAttributeNS?.(R, "id") || data.getAttribute?.("r:id") || "", `${shape?.getAttribute?.("alt") ?? ""} ${data.getAttribute?.("o:title") ?? ""}`, null);
    }
    // A list is one block of words however many lines it has, as the answer's text counts it.
    const said = paragraphText(p, new Set());
    const list = said.trim() ? listLine(p, said) !== null : false;
    if (said.trim() && !(list && inList)) words++;
    inList = list;
  }
  return { pictures: out, unshown };
}

/** Every `w:p` under a node in order, including those inside a table or a nested control. */
function paragraphs(n: XNode, acc: XNode[] = []): XNode[] {
  for (const c of children(n)) {
    if (isW(c, "p")) acc.push(c);
    else if (c.nodeType === 1) paragraphs(c, acc);
  }
  return acc;
}

/**
 * D-177: a paragraph Word shows as a list line. The branded proposal writes bullets in the
 * template's bullet styles (no typed "• ") and numbered lines as typed "1. " with a hanging
 * indent; a person may also turn lines into Word's own bullets. Each comes back as the app's
 * list line, two spaces of indent per level, so the answer reads as it was written.
 */
function listLine(p: XNode, text: string): { line: string; depth: number; ordered: boolean } | null {
  const pPr = children(p).find((c) => isW(c, "pPr"));
  const props = pPr ? children(pPr) : [];
  const style = attr(props.find((c) => isW(c, "pStyle")) ?? p, "val");
  const numPr = props.find((c) => isW(c, "numPr"));
  const ind = props.find((c) => isW(c, "ind"));
  const left = Number(attr(ind ?? p, "left") || attr(ind ?? p, "start") || 0);
  const hanging = Number(attr(ind ?? p, "hanging") || 0);
  const typed = /^\d{1,3}[.)][ \t]/.test(text);
  if (typed && hanging > 0) {
    const depth = Math.max(0, Math.round(left / 360) - 1);
    return { line: `${"  ".repeat(depth)}${text}`, depth, ordered: true };
  }
  const bulletStyle = /bullet/i.test(style);
  if (!bulletStyle && !numPr) return null;
  const ilvl = numPr ? Number(attr(children(numPr).find((c) => isW(c, "ilvl")) ?? p, "val") || 0) : 0;
  const styleDepth = Number(/(\d)(?:\D*)$/.exec(style)?.[1] ?? 1) - 1;
  const depth = Math.max(ilvl, bulletStyle ? styleDepth : 0, 0);
  return { line: `${"  ".repeat(depth)}${typed || /^[•-][ \t]/.test(text) ? text : `• ${text}`}`, depth, ordered: typed };
}

/** D-280: a bullet or number typed at the start of a plain paragraph, as the working copy prints each list line. */
function typedListLine(text: string): { line: string; depth: number; ordered: boolean } | null {
  const m = /^( *)(?:[•-]|(\d{1,3})[.)])[ \t]/.exec(text);
  return m ? { line: text, depth: Math.floor(m[1].length / 2), ordered: m[2] !== undefined } : null;
}

/**
 * D-276: a paragraph in TSI Heading 1 to 3, or in Word's own Heading 1 to 9, comes back as the
 * answer's "# ", "## " or "### " line: a person may pick either in Word. Heading 4 and down read as
 * "### " (D-334).
 */
function headingLevelOf(p: XNode): HeadingLevel | null {
  const pPr = children(p).find((c) => isW(c, "pPr"));
  const styleNode = pPr && children(pPr).find((c) => isW(c, "pStyle"));
  const m = styleNode ? /^(?:TSI)?Heading([1-9])$/i.exec(attr(styleNode, "val")) : null;
  return m ? headingLevel(Number(m[1])) : null;
}

/** A control's paragraphs and tables in order (D-278), looking inside anything else that holds them. */
function parts(n: XNode, acc: XNode[] = []): XNode[] {
  for (const c of children(n)) {
    if (isW(c, "p") || isW(c, "tbl")) acc.push(c);
    else if (c.nodeType === 1) parts(c, acc);
  }
  return acc;
}

/** D-278, D-653: the stored mark of a paragraph in a marked answer style (TSI Lead, TSI Eyebrow Blue and the rest), or null. */
function markOf(p: XNode): string | null {
  const pPr = children(p).find((c) => isW(c, "pPr"));
  const styleNode = pPr && children(pPr).find((c) => isW(c, "pStyle"));
  const word = styleNode ? attr(styleNode, "val") : "";
  return PARAGRAPH_STYLES.find((s) => s.word === word && s.mark.startsWith("[["))?.mark ?? null;
}

/** D-653: the styles a paragraph reads as Body text in by design: TSI Body Text and its spacing variants, and Word's own body styles. */
const BODY_STYLE = /^(?:TSIBodyText.*|Normal|BodyText\d?|NoSpacing|ListParagraph)$/i;
function bodyStyled(p: XNode): boolean {
  const pPr = children(p).find((c) => isW(c, "pPr"));
  const styleNode = pPr && children(pPr).find((c) => isW(c, "pStyle"));
  return !styleNode || BODY_STYLE.test(attr(styleNode, "val"));
}

/** Word's own limit on a table's columns; an uploaded file that claims more is read as this many. */
const WORD_MAX_COLUMNS = 63;

/** D-462: how many grid columns a `w:tcPr` or `w:trPr` setting covers, 0 when it is not set, never more than Word allows. */
function gridCount(props: XNode | undefined, name: string): number {
  const n = props && children(props).find((c) => isW(c, name));
  return n ? Math.min(WORD_MAX_COLUMNS, Math.max(0, Number.parseInt(attr(n, "val"), 10) || 0)) : 0;
}

/**
 * D-462, D-463: a row's cells with their grid span and w:vMerge, so each stays under its column; a short
 * row gets empty cells for the columns it leaves out.
 */
function rowRuns(tr: XNode, authors: Set<string>): Array<{ text: string; across: number; joinsAbove: boolean }> {
  const trPr = children(tr).find((c) => isW(c, "trPr"));
  const empty = (n: number) => Array.from({ length: n }, () => ({ text: "", across: 1, joinsAbove: false }));
  const cells = children(tr)
    .filter((c) => isW(c, "tc"))
    .map((tc) => {
      const tcPr = children(tc).find((c) => isW(c, "tcPr"));
      const vMerge = tcPr && children(tcPr).find((c) => isW(c, "vMerge"));
      return {
        text: paragraphs(tc).map((p) => paragraphText(p, authors)).join("\n").trim(),
        across: Math.max(1, gridCount(tcPr, "gridSpan")),
        joinsAbove: !!vMerge && attr(vMerge, "val") !== "restart",
      };
    });
  return [...empty(gridCount(trPr, "gridBefore")), ...cells, ...empty(gridCount(trPr, "gridAfter"))];
}

/**
 * D-278: a table in an answer as its stored lines. The first row is a header when Word repeats it on
 * each page or its look marks a header row in TSI Table, as the exports write it. A header cell or a
 * label (the first column of a table with no header) that is bold all through comes back without
 * the marks: the export set that bold, not the writer.
 */
function tableText(tbl: XNode, authors: Set<string>): string {
  const rows = children(tbl).filter((c) => isW(c, "tr"));
  const tblPr = children(tbl).find((c) => isW(c, "tblPr"));
  const style = tblPr && children(tblPr).find((c) => isW(c, "tblStyle"));
  const look = tblPr && children(tblPr).find((c) => isW(c, "tblLook"));
  const trPr = rows[0] && children(rows[0]).find((c) => isW(c, "trPr"));
  const repeats = !!trPr && children(trPr).some((c) => isW(c, "tblHeader"));
  const header = repeats || (!!style && attr(style, "val") === "TSITable" && !!look && attr(look, "firstRow") === "1");
  const { rows: cells, merges } = fromRuns(rows.map((r) => rowRuns(r, authors)), header);
  const width = Math.max(1, ...cells.map((r) => r.length));
  const plain = (cell: string) => {
    const m = /^\*\*([^*]+)\*\*$/.exec(cell);
    return m ? m[1] : cell;
  };
  return tableMd({ header, rows: cells.map((r, i) => r.map((cell, c) => ((header && i === 0) || (!header && width > 1 && c === 0) ? plain(cell) : cell))), merges });
}

/**
 * The words of a control's paragraphs: a blank line between paragraphs, one line break inside a
 * list. A top-level line of the other kind (numbers after bullets) starts a new list.
 */
function controlText(content: XNode, authors: Set<string>, restyled = { n: 0 }): string {
  let out = "";
  let run: boolean | null = null;
  for (const p of parts(content)) {
    if (isW(p, "tbl")) {
      const table = tableText(p, authors);
      if (table.replace(/[|\s-]/g, "")) out += `${out ? "\n\n" : ""}${table}`;
      run = null;
      continue;
    }
    const words = paragraphText(p, authors);
    const mark = words.trim() ? markOf(p) : null;
    if (mark) {
      if (out) out += "\n\n";
      out += `${mark}${words.replace(/\s*\n\s*/g, " ").trim()}`;
      run = null;
      continue;
    }
    const level = words.trim() ? headingLevelOf(p) : null;
    if (level) {
      if (out) out += "\n\n";
      out += `${headingStyle(level).mark}${words.replace(/\s*\n\s*/g, " ").trim()}`;
      run = null;
      continue;
    }
    const list = words.trim() ? (listLine(p, words) ?? typedListLine(words)) : null;
    if (!list && words.trim() && !bodyStyled(p)) restyled.n++;
    const joins = list !== null && run !== null && (list.depth > 0 || list.ordered === run);
    if (out) out += joins ? "\n" : "\n\n";
    out += list?.line ?? words;
    run = list === null ? null : list.depth === 0 ? list.ordered : run;
  }
  return out;
}

/**
 * D-177: the same answer whether lists sit after a blank line or a single one, "- " or "• ".
 * D-280: and whether lines sit after a blank line or a single one, since each prints as its own paragraph.
 */
function sameAnswer(uploaded: string, base: string): boolean {
  const a = normalizeText(uploaded);
  if (a === base) return true;
  const shape = (t: string) =>
    JSON.stringify(parseBlocks(t.replace(/^( *)-([ \t])/gm, "$1•$2")).flatMap((b): Block[] => (b.type === "p" ? b.text.split("\n").map((text) => ({ type: "p", text })) : [b])));
  return shape(a) === shape(base);
}

/**
 * Word can collapse an empty box into a zero-width control inside a paragraph, and
 * what a person then types lands right after it. When the box itself is empty, the words
 * that follow it in the same paragraph, up to any next box, are its answer.
 */
function typedBeside(sdt: XNode, authors: Set<string>): string {
  const rest: XNode[] = [];
  for (let n = sdt.nextSibling; n && !isW(n, "sdt"); n = n.nextSibling) rest.push(n);
  return paragraphText({ nodeType: 1, nodeName: "w:p", childNodes: rest }, authors);
}

/** Reads the tagged controls out of a .docx. Controls without a TSI tag are ignored. */
export async function readTaggedDocx(buffer: Buffer): Promise<{ items: ReadItem[]; lines: ReadItem<FieldTag>[]; unknownTags: number }> {
  // D-054: measured before JSZip unpacks it; a zip bomb would otherwise take the process down.
  checkZip(buffer, ROUND_TRIP_LIMITS, "This Word file");
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error("That file is not a Word document (.docx).");
  }
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) throw new Error("That file is not a Word document (.docx).");
  const doc = new DOMParser().parseFromString(xml, "text/xml") as unknown as { getElementsByTagNameNS(ns: string, n: string): ArrayLike<XNode> };
  const rels = await relsOf(zip);
  const items: ReadItem[] = [];
  // D-277: the branded proposal's lines a person writes.
  const lines: ReadItem<FieldTag>[] = [];
  let unknownTags = 0;
  const seen = new Set<string>();
  for (const sdt of Array.from(doc.getElementsByTagNameNS(W, "sdt"))) {
    const pr = children(sdt).find((c) => isW(c, "sdtPr"));
    const tagNode = pr && children(pr).find((c) => isW(c, "tag"));
    const value = tagNode ? attr(tagNode, "val") : "";
    if (!value.startsWith("tsi:")) continue;
    const tag = parseTag(value) ?? parseFieldTag(value);
    if (!tag) {
      unknownTags++;
      continue;
    }
    // A control copied inside the document keeps its tag; the first one is the answer.
    const key = tag.target_type === "proposal_field" ? `${tag.target_type}:${tag.rfp_id}:${tag.field}` : `${tag.target_type}:${tag.target_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const content = children(sdt).find((c) => isW(c, "sdtContent"));
    const authors = new Set<string>();
    // A box still showing its placeholder words (word-tags.ts) is empty.
    const showing = !!pr && children(pr).some((c) => isW(c, "showingPlcHdr"));
    const restyled = { n: 0 };
    const text =
      showing || !content
        ? ""
        : isW(sdt.parentNode ?? sdt, "p")
          ? paragraphText(content, authors) || typedBeside(sdt, authors)
          : controlText(content, authors, restyled);
    if (tag.target_type === "proposal_field") {
      lines.push({ tag, text: normalizeText(text), authors: [...authors], pictures: [], unshown: 0, restyled: 0 });
      continue;
    }
    const found = !showing && content && hasPicture(content) ? await picturesIn(content, zip, rels) : { pictures: [], unshown: 0 };
    items.push({ tag, text: normalizeText(text), authors: [...authors], ...found, restyled: restyled.n });
  }
  return { items, lines, unknownTags };
}

/** What a Word file with none of the app's answer markers in it gets, on the page and on Ask's card (D-218). */
export const NO_MARKERS = "No answers from this app were found in that file. Upload a copy that was downloaded from here; a file that was retyped or pasted into a new document loses the markers.";

export type UploadResult =
  | {
      ok: true;
      document_import_id: string;
      found: number;
      unchanged: number;
      changed: number;
      /** D-277: of `changed`, the branded proposal's lines (the summary, the letter's). */
      lines_changed: number;
      unknown: number;
      comments?: FromWordCounts;
      pictures: number;
      /** Answers or entries whose box held a picture the upload can't bring back, so the words say so (D-236). */
      pictures_left: number;
      /** D-460: answers whose box held a picture or chart Signet cannot show (EMF, a Word chart, SmartArt). */
      pictures_unshown: number;
      /** D-653: paragraphs of the file's answers and entries that were in a Word style Signet does not keep, read as Body text. */
      restyled: number;
    }
  | { ok: false; message: string };

const latestAnswer = (db: Db, requirement_id: string) =>
  db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(desc(response_items.version)).get();

function libraryText(db: Db, content_item_id: string, version: number): string | null {
  const v = db
    .select({ body: content_item_versions.body })
    .from(content_item_versions)
    .where(and(eq(content_item_versions.content_item_id, content_item_id), eq(content_item_versions.version, version)))
    .get();
  if (v) return v.body;
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  return item && item.version === version ? item.content_text_or_reference : null;
}

/**
 * Stores the file, reads it, and records one proposed change per edited item. `rfp_id`
 * scopes an RFP upload: answers from another RFP are counted as unknown, not applied.
 */
export async function importEditedDocument(
  db: Db,
  input: { rfp_id: string | null; file_name: string; buffer: Buffer; actor_id: string; now?: Date },
): Promise<UploadResult> {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to upload the document." };
  // D-612: a copy for one RFP comes back only to an RFP this person may change. A copy with no RFP only proposes changes, each checked when a person accepts it.
  const refused = input.rfp_id ? rfpRefusal(db, input.rfp_id, input.actor_id) : null;
  if (refused) return { ok: false, message: refused.message };
  let read: Awaited<ReturnType<typeof readTaggedDocx>>;
  try {
    read = await readTaggedDocx(input.buffer);
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  if (read.items.length === 0 && read.lines.length === 0) {
    return { ok: false, message: NO_MARKERS };
  }

  let unknown = read.unknownTags;
  let unchanged = 0;
  // D-233: pictures in the answers' boxes that differ from their graphics, each a row to decide.
  const pictureRows: ReturnType<typeof picturesToDecide> = [];
  // D-236: a box whose picture has nothing to be decided against (a library entry, or an answer the
  // copy had no version of) keeps its words only; the upload counts it so nobody thinks it was saved.
  let left = 0;
  let unshownIn = 0;
  // D-653: paragraphs of the file's answers and entries, changed or not, in a Word style Signet does not keep: a style set with no word changed is lost too.
  let restyledIn = 0;
  const proposals: Proposal[] = [];
  // Only the branded proposal has these lines, and only it prints the client's name for "[Client Name]" in an answer (D-659).
  const proposalCopy = read.lines.length > 0;
  const clients = new Map<string, string>();
  const clientOf = (rfp_id: string) => {
    if (!clients.has(rfp_id)) clients.set(rfp_id, printedClient(db, rfp_id));
    return clients.get(rfp_id)!;
  };
  // Words an earlier upload already proposed for the same item count as unchanged, so the same
  // file uploaded twice doesn't list every change again.
  const seen = (target_id: string, uploaded: string) => proposedBefore(db, target_id, uploaded);
  // D-204: the people's comments in an RFP's copy come back onto their threads. A file whose
  // comments can't be read still brings its answers back. D-414: it also says what was typed in the letter outside its box.
  const rfp = input.rfp_id ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get() : undefined;
  const extras = rfp ? await readWordExtras(input.buffer, appWords(db, rfp)).catch(() => null) : null;
  const inFile: WordComment[] = extras?.comments ?? [];
  for (const item of read.lines) {
    // D-277: a line of the branded proposal, on this RFP only.
    if (!input.rfp_id || item.tag.rfp_id !== input.rfp_id || !isWordField(item.tag.field)) {
      unknown++;
      continue;
    }
    // D-414: paragraphs typed in the letter beside its box make, with the box's own words, one letter
    // for a person to choose ("Use as the letter body"), never two open replacements of the body.
    const typedBeside = item.tag.field === "letter_body" && extras?.letter ? extras.letter : null;
    const text = typedBeside ? [...typedBeside.before, item.text, ...typedBeside.after].filter((t) => t.trim()).join("\n\n") : item.text;
    const line = (() => {
      try {
        return lineFromWord(db, item.tag, text, sameAnswer);
      } catch {
        return undefined;
      }
    })();
    if (line === undefined) {
      unknown++;
      continue;
    }
    if (!line || seen(line.target_id, line.proposed_text)) {
      unchanged++;
      continue;
    }
    proposals.push({ target_type: "proposal_field", ...line, authors: item.authors, ...(typedBeside ? { reason: LETTER_OUTSIDE } : {}) });
  }
  for (const item of read.items) {
    if (item.tag.target_type === "response_item") {
      const req = db.select().from(requirements).where(eq(requirements.requirement_id, item.tag.target_id)).get();
      if (!req || (input.rfp_id && req.rfp_id !== input.rfp_id)) {
        unknown++;
        continue;
      }
      const base = item.tag.version
        ? db.select().from(response_items).where(and(eq(response_items.requirement_id, req.requirement_id), eq(response_items.version, item.tag.version))).get()
        : null;
      if (item.tag.version && !base) {
        unknown++;
        continue;
      }
      restyledIn += item.restyled;
      // D-233: the box's pictures are compared with the answer's graphics on their own rows; the words without them.
      if (!base && (item.pictures.length || item.unshown)) left++;
      else if (item.unshown) unshownIn++;
      const shown = base?.response_text ?? "";
      const pics = base ? picturesToDecide(db, { rfp_id: req.rfp_id, requirement_id: req.requirement_id, base_text: shown, base_version: base.version, pictures: item.pictures }) : [];
      pictureRows.push(...pics);
      const stored = withoutFigures(shown);
      const baseWords = proposalCopy ? withClient(stored, clientOf(req.rfp_id)) : stored;
      if (sameAnswer(item.text, textForMode(baseWords, item.tag.mode))) {
        unchanged++;
        continue;
      }
      const uploaded = item.tag.mode === "w" ? restoreMarkers(item.text, baseWords) : item.text;
      if (seen(req.requirement_id, uploaded)) {
        unchanged++;
        continue;
      }
      proposals.push({
        target_type: "response_item",
        target_id: req.requirement_id,
        base_version: item.tag.version,
        base_text: baseWords,
        current_version: latestAnswer(db, req.requirement_id)?.version ?? 0,
        proposed_text: uploaded,
        authors: item.authors,
      });
    } else {
      const item_ = db.select().from(content_items).where(eq(content_items.content_item_id, item.tag.target_id)).get();
      const baseWords = item_ ? libraryText(db, item_.content_item_id, item.tag.version) : null;
      if (!item_ || baseWords === null) {
        unknown++;
        continue;
      }
      restyledIn += item.restyled;
      if (item.pictures.length || item.unshown) left++;
      if (sameAnswer(item.text, textForMode(baseWords, item.tag.mode))) {
        unchanged++;
        continue;
      }
      const uploaded = item.tag.mode === "w" ? restoreMarkers(item.text, baseWords) : item.text;
      if (seen(item_.content_item_id, uploaded)) {
        unchanged++;
        continue;
      }
      proposals.push({
        target_type: "content_item",
        target_id: item_.content_item_id,
        base_version: item.tag.version,
        base_text: baseWords,
        current_version: item_.version,
        proposed_text: uploaded,
        authors: item.authors,
      });
    }
  }

  // The file is kept as uploaded, next to the RFP's exports, so the record points at real bytes.
  const now = input.now ?? new Date();
  const checksum = createHash("sha256").update(input.buffer).digest("hex");
  const dir = path.join(process.cwd(), "data", "uploads", input.rfp_id ?? "library");
  fs.mkdirSync(dir, { recursive: true });
  const safe = path.basename(input.file_name).replace(/[^\w.\- ()]+/g, "_").slice(-120) || "upload.docx";
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-${safe}`);
  fs.writeFileSync(file, input.buffer);

  const lines_changed = proposals.filter((p) => p.target_type === "proposal_field").length;
  const summary: { found: number; lines?: number; unchanged: number; changed: number; unknown: number; comments?: FromWordCounts } = {
    found: read.items.length,
    ...(read.lines.length ? { lines: read.lines.length } : {}),
    unchanged,
    changed: proposals.length,
    unknown,
  };
  const row = db.transaction((tx) => {
    const imp = tx
      .insert(document_imports)
      .values({ rfp_id: input.rfp_id, file_name: path.basename(input.file_name), file_path: path.relative(process.cwd(), file), checksum, uploaded_by: input.actor_id, uploaded_at: now.toISOString(), summary })
      .returning()
      .get();
    recordEvent(tx, {
      correlation_id: `import-${imp.document_import_id}`,
      rfp_id: input.rfp_id,
      event_type: "document_import.uploaded",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "document_import",
      related_object_id: imp.document_import_id,
      metadata: { file_name: imp.file_name, checksum, ...summary },
    });
    propose(txDb(tx), { rfp_id: input.rfp_id, source: "word", actor_id: input.actor_id, proposals, batch_id: imp.document_import_id, now });
    recordPictures(txDb(tx), imp.document_import_id, pictureRows, now);
    if (rfp && inFile.length) {
      summary.comments = commentsFromWord(tx, { rfp_id: rfp.rfp_id, document_import_id: imp.document_import_id, uploader: input.actor_id, comments: inFile, now });
      tx.update(document_imports).set({ summary }).where(eq(document_imports.document_import_id, imp.document_import_id)).run();
    }
    return imp;
  });
  return { ok: true, document_import_id: row.document_import_id, ...summary, lines_changed, pictures: pictureRows.length, pictures_left: left, pictures_unshown: unshownIn, restyled: restyledIn };
}

/** One upload with its proposed changes, for the review page. */
export function documentImport(db: Db, document_import_id: string) {
  const imp = db.select().from(document_imports).where(eq(document_imports.document_import_id, document_import_id)).get();
  if (!imp) return null;
  return { import: imp, changes: batch(db, document_import_id) };
}

/** Uploads for an RFP (or the library, with null), newest first, with how many changes still wait. */
export function documentImportsFor(db: Db, rfp_id: string | null) {
  const imports = db
    .select()
    .from(document_imports)
    .where(rfp_id ? eq(document_imports.rfp_id, rfp_id) : isNull(document_imports.rfp_id))
    .orderBy(desc(document_imports.uploaded_at))
    .all();
  return imports.map((imp) => {
    const changes = db.select({ decision: proposed_changes.decision }).from(proposed_changes).where(eq(proposed_changes.batch_id, imp.document_import_id)).all();
    return { ...imp, pending: changes.filter((c) => c.decision === "pending").length, accepted: changes.filter((c) => c.decision === "accepted").length };
  });
}
