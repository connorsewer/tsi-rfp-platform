import { eq } from "drizzle-orm";
import { questionWords } from "@/lib/write/checkbox-options";
import { DOMParser } from "@xmldom/xmldom";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { headingWords, isHeading, printedHeading } from "@/lib/extract/outline";
import { FORM_LINE } from "@/lib/extract/destination-words";
import { printedLabels } from "@/lib/rfp/source-label";
import { printable } from "@/lib/text/printable";
import { checkZip, ROUND_TRIP_LIMITS } from "@/lib/ingest/zip-guard";
import type { CommentInFile } from "@/lib/comments/word";
import { parseFieldTag, parseTag } from "./word-tags";
import { AFTER_BODY } from "./proposal/letter";

/**
 * Writer view W3: what a working copy brings back besides the answers in their boxes. upload.ts
 * reads the boxes; this reads the rest, so nothing a person wrote in Word is dropped silently:
 * their Word comments, each on the answer it was attached to, and paragraphs typed outside the
 * boxes, each after the answer it follows. The file is kept as uploaded, so the review page reads
 * these from it. D-204: a comment carries its paragraph id, the comment it replies to, whether it
 * was resolved in Word and the words its range covers, so it lands on the thread it belongs to.
 */

/** D-204: a person's comment as the file holds it; comments/word.ts lands it on the threads. */
export type WordComment = CommentInFile;

export interface LooseWords {
  text: string;
  /** The requirement whose box it was typed after; null before the first box. */
  after: string | null;
}

/**
 * D-414. Paragraphs a person typed in the letter outside its Letter box, between "Dear …" and the
 * template's "The individual below …": those before the box and those after it, in order. Only a
 * branded copy that carries the Letter box has them.
 */
export interface LetterOutside {
  before: string[];
  after: string[];
}

export interface WordExtras {
  comments: WordComment[];
  loose: LooseWords[];
  /** D-414: present when a person typed in the letter outside its box. */
  letter?: LetterOutside;
}

/** A file's comments read at most: far past any real copy, and a bound on what one upload can write. */
export const WORD_COMMENTS_MAX = 1000;
/** A name as typed in Word, kept to a sensible length. */
const AUTHOR_MAX = 120;

/** The author the app's own comments carry (word.ts): they went out with the file and aren't news coming back. */
export const APP_AUTHOR = "Signet";
/** Files sent out before the rename (D-227) carry the old name on the same comments. */
const APP_AUTHORS = new Set([APP_AUTHOR, "TSI RFX"]);

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
type XNode = { nodeType: number; localName?: string | null; namespaceURI?: string | null; childNodes: ArrayLike<XNode>; getAttributeNS?(ns: string, n: string): string; getAttribute?(n: string): string | null; data?: string };
const W14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const isW = (n: XNode, name: string) => n.nodeType === 1 && n.localName === name && n.namespaceURI === W;
const attr = (n: XNode, name: string) => n.getAttributeNS?.(W, name) || n.getAttribute?.(`w:${name}`) || "";
const attrIn = (n: XNode, ns: string, prefix: string, name: string) => (n.getAttributeNS?.(ns, name) || n.getAttribute?.(`${prefix}:${name}`) || "").toUpperCase() || null;
/** A paragraph id as Word writes one, eight hex digits; anything else in a file is no key at all. */
const paraId = (v: string | null) => (v && /^[0-9A-F]{8}$/.test(v) ? v : null);
const kids = (n: XNode) => Array.from(n.childNodes);

/** A node's words as they'd print with tracked changes accepted: deletions out. `lines` false leaves out a proposal line's control (D-277). */
function words(n: XNode, lines = true): string {
  let out = "";
  for (const c of kids(n)) {
    if (c.nodeType !== 1 || isW(c, "del") || isW(c, "delText") || isW(c, "instrText")) continue;
    if (!lines && isLine(c)) continue;
    if (isW(c, "t")) out += kids(c).map((t) => t.data ?? "").join("");
    else if (isW(c, "tab")) out += " ";
    else out += words(c, lines);
  }
  return out;
}

/** D-277: the line a control holds (the summary, the letter's), which upload.ts reads back; null for any other node. */
function lineOf(n: XNode): string | null {
  if (!isW(n, "sdt")) return null;
  const pr = kids(n).find((c) => isW(c, "sdtPr"));
  const tag = pr && kids(pr).find((c) => isW(c, "tag"));
  return tag ? (parseFieldTag(attr(tag, "val"))?.field ?? null) : null;
}
const isLine = (n: XNode) => lineOf(n) !== null;

/** D-414: the letter's lines. A comment met before the letter's section break is on the letter, never on an answer. */
const LETTER_LINES = new Set(["salutation", "letter_body", "outcome", "goal"]);
/** Whether a node holds one of the letter's lines anywhere inside it (the "Dear …" paragraph holds its control). */
const holdsLetterLine = (n: XNode): boolean => (lineOf(n) !== null && LETTER_LINES.has(lineOf(n)!)) || kids(n).some((c) => c.nodeType === 1 && holdsLetterLine(c));
/** A paragraph holding a proposal line that is not the letter's (the contact block, the signer): past the body. */
const holdsOtherLine = (n: XNode): boolean => (lineOf(n) !== null && !LETTER_LINES.has(lineOf(n)!)) || kids(n).some((c) => c.nodeType === 1 && holdsOtherLine(c));
const holdsLine = (n: XNode, field: string): boolean => lineOf(n) === field || kids(n).some((c) => c.nodeType === 1 && holdsLine(c, field));
/** A paragraph that ends a section: its properties carry the section's. */
const endsSection = (p: XNode) => {
  const pPr = kids(p).find((c) => isW(c, "pPr"));
  return !!pPr && kids(pPr).some((c) => isW(c, "sectPr"));
};

/** Word's own table of contents, which it fills in when the file opens: its lines are no one's words. */
const isContents = (p: XNode) => {
  const pPr = kids(p).find((c) => isW(c, "pPr"));
  const style = pPr && kids(pPr).find((c) => isW(c, "pStyle"));
  return !!style && /^TOC/i.test(attr(style, "val"));
};

const tagOf = (sdt: XNode): string | null => {
  const pr = kids(sdt).find((c) => isW(c, "sdtPr"));
  const tag = pr && kids(pr).find((c) => isW(c, "tag"));
  const t = tag ? parseTag(attr(tag, "val")) : null;
  return t ? t.target_id : null;
};

/**
 * Reads the comments and the loose paragraphs out of an edited working copy. `known` says which
 * paragraph text outside the boxes the app wrote itself (the cover, headings, questions), so only
 * a person's words count as loose.
 */
export async function readWordExtras(buffer: Buffer, known: (text: string) => boolean): Promise<WordExtras> {
  checkZip(buffer, ROUND_TRIP_LIMITS, "This Word file");
  const zip = await JSZip.loadAsync(buffer);
  const parse = (xml: string) => new DOMParser().parseFromString(xml, "text/xml") as unknown as XNode & { documentElement: XNode };
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) return { comments: [], loose: [] };
  const doc = parse(docXml);

  const loose: LooseWords[] = [];
  const anchors = new Map<string, string | null>();
  // D-414: the letter, in a branded copy. Comments met before its section break are on it; words typed
  // between "Dear …" and "The individual below …" outside its box are offered as the letter's body.
  let letterSeen = false;
  let letterDone = false;
  const onLetter = new Set<string>();
  const hasBody = /:letter_body:/.test(docXml);
  const branded = /w:val="tsi:p:[^"]*:(?:salutation|letter_body|outcome|goal):/.test(docXml);
  /** The words a comment's range covers are read inside a box, and on a branded copy's cover and letter. */
  const reading = (inBox: string | null) => !!inBox || (branded && !letterDone);
  let zone: "pre" | "in" | "done" = hasBody ? "pre" : "done";
  let bodySeen = false;
  const outside: LetterOutside = { before: [], after: [] };
  /** Comments met outside every box: they belong to the next one (a question line's comment is on the answer under it). */
  let waiting: string[] = [];
  /** The words inside a box each open range covers so far. */
  const open = new Map<string, string>();
  const ranged = new Map<string, string>();
  let current: string | null = null;
  const place = (id: string, inBox: string | null) => {
    if (anchors.has(id)) return;
    anchors.set(id, inBox);
    if (!inBox) waiting.push(id);
  };
  const walk = (n: XNode, inBox: string | null, inLine = false) => {
    for (const c of kids(n)) {
      if (c.nodeType !== 1) continue;
      if (isW(c, "commentRangeStart")) {
        const id = attr(c, "id");
        place(id, inBox);
        if (reading(inBox)) open.set(id, "");
        continue;
      }
      if (isW(c, "commentRangeEnd")) {
        const id = attr(c, "id");
        if (open.has(id)) ranged.set(id, open.get(id)!);
        open.delete(id);
        continue;
      }
      if (isW(c, "commentReference")) {
        place(attr(c, "id"), inBox);
        continue;
      }
      if (reading(inBox) && (isW(c, "t") || isW(c, "tab") || isW(c, "br"))) {
        const t = isW(c, "t") ? kids(c).map((x) => x.data ?? "").join("") : isW(c, "br") ? "\n" : " ";
        for (const [id, sofar] of open) open.set(id, sofar + t);
        continue;
      }
      if (isW(c, "sdt")) {
        const target = tagOf(c);
        if (target) {
          current = target;
          for (const id of waiting) anchors.set(id, target);
          waiting = [];
          walk(c, target);
          continue;
        }
        // D-277: a proposal line's words come back as its own change, never as words typed outside.
        if (isLine(c)) {
          const field = lineOf(c)!;
          if (LETTER_LINES.has(field)) letterSeen = true;
          if (field === "letter_body") {
            bodySeen = true;
            if (zone === "pre") zone = "in";
          }
          walk(c, inBox, true);
          continue;
        }
      }
      const topParagraph = isW(c, "p") && !inBox && !inLine;
      if (topParagraph && !isContents(c)) {
        const text = words(c, false).replace(/\s+/g, " ").trim();
        // The body ends at the template's authorized sentence; if a person changed that, at the first
        // paragraph after the box that the file wrote itself or that holds the contact or signer.
        if (zone === "in" && (AFTER_BODY.test(text) || (bodySeen && (holdsOtherLine(c) || (!!text && known(text)))))) zone = "done";
        if (zone === "in" && text && !holdsLetterLine(c)) (bodySeen ? outside.after : outside.before).push(text);
        else if (text && !known(text)) loose.push({ text, after: current });
      }
      if (topParagraph && holdsLetterLine(c)) letterSeen = true;
      walk(c, inBox, inLine);
      if (topParagraph && zone === "pre" && holdsLine(c, "salutation")) zone = "in";
      if (topParagraph && endsSection(c)) {
        if (zone === "in") zone = "done";
        if (letterSeen && !letterDone) {
          letterDone = true;
          for (const id of waiting) {
            anchors.set(id, null);
            onLetter.add(id);
          }
          waiting = [];
        }
      }
      if (isW(c, "p") && reading(inBox)) for (const [id, sofar] of open) open.set(id, sofar + "\n");
    }
  };
  walk(doc.documentElement, null);
  // After the last box there is no next one: they belong to the last.
  for (const id of waiting) anchors.set(id, current);

  // Threads and "done": commentsExtended.xml, by each comment's last paragraph id.
  const parentOf = new Map<string, string>();
  const doneKeys = new Set<string>();
  const extXml = await zip.file("word/commentsExtended.xml")?.async("string");
  if (extXml) {
    const all = (n: XNode): XNode[] => kids(n).flatMap((k) => (k.nodeType === 1 ? [k, ...all(k)] : []));
    for (const e of all(parse(extXml).documentElement)) {
      if (e.localName !== "commentEx" || e.namespaceURI !== W15) continue;
      const key = paraId(attrIn(e, W15, "w15", "paraId"));
      if (!key) continue;
      const parent = paraId(attrIn(e, W15, "w15", "paraIdParent"));
      if (parent) parentOf.set(key, parent);
      if (/^(1|true)$/i.test(attrIn(e, W15, "w15", "done") ?? "")) doneKeys.add(key);
    }
  }

  const comments: WordComment[] = [];
  const commentsXml = await zip.file("word/comments.xml")?.async("string");
  if (commentsXml) {
    for (const c of kids(parse(commentsXml).documentElement)) {
      if (!isW(c, "comment")) continue;
      if (comments.length >= WORD_COMMENTS_MAX) break;
      const author = attr(c, "author").replace(/\s+/g, " ").trim().slice(0, AUTHOR_MAX) || "Someone";
      if (APP_AUTHORS.has(author)) continue;
      const paras = kids(c).filter((p) => isW(p, "p"));
      const text = paras
        .map((p) => words(p).trim())
        .filter(Boolean)
        .join("\n");
      if (!text) continue;
      const last = paras.at(-1);
      const key = last ? paraId(attrIn(last, W14, "w14", "paraId")) : null;
      const id = attr(c, "id");
      const range = ranged.get(id)?.replace(/\s+/g, " ").trim();
      comments.push({
        ...(onLetter.has(id) ? { letter: true } : {}),
        key,
        parent: key ? (parentOf.get(key) ?? null) : null,
        done: key ? doneKeys.has(key) : false,
        author,
        date: attr(c, "date") || null,
        text,
        on: anchors.get(id) ?? null,
        words: range || null,
      });
    }
  }
  return { comments, loose, ...(outside.before.length || outside.after.length ? { letter: outside } : {}) };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The words an RFP's working copy writes outside the boxes (word.ts): the cover (the RFP's name,
 * its buyer and the instructions), the RFP's headings, each question's line and the line under it.
 * A person's own words are anything else.
 */
export function appWords(db: Db, rfp: { rfp_id: string; rfp_name: string; issuer_name: string }): (text: string) => boolean {
  const rows = db.select({ requirement_id: requirements.requirement_id, requirement_text: requirements.requirement_text, source_label: requirements.source_label, kind: requirements.kind, response_type: requirements.response_type, options_chosen: requirements.options_chosen }).from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
  const printed = printedLabels(db, rfp.rfp_id);
  // A heading goes out with its number in front ("3.1 Scope of Work").
  // D-416: as it prints now, without the RFP's trailing colon, and as a copy downloaded before then printed it.
  const headings = rows.filter(isHeading).flatMap((h) => [norm(printedHeading(h, printed)), norm(headingWords(h, printed))]);
  const exact = new Set([...rows.flatMap((r) => [norm(r.requirement_text), norm(printable(r.requirement_text)), norm(questionWords(r))]), ...headings, norm(rfp.rfp_name), norm(rfp.issuer_name), FORM_LINE]);
  return (text) => {
    const t = norm(text);
    if (exact.has(t)) return true;
    // "3.3.1 · Describe how…": the question's own words after its label.
    const dot = t.indexOf(" · ");
    if (dot >= 0 && exact.has(t.slice(dot + 3))) return true;
    return /^(Version \d+, |No answer yet: |Working copy, \d{4}-\d{2}-\d{2}\.$|Edit the answers in their boxes|The app's notes on the words are Word comments|Comments from the team are on the words|Answer \S+$)/.test(t);
  };
}
