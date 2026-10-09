import { eq } from "drizzle-orm";
import { DOMParser } from "@xmldom/xmldom";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { checkZip, ROUND_TRIP_LIMITS } from "@/lib/ingest/zip-guard";
import { parseTag } from "./word-tags";

/**
 * Writer view W3: what a working copy brings back besides the answers in their boxes. upload.ts
 * reads the boxes; this reads the rest, so nothing a person wrote in Word is dropped silently:
 * their Word comments, each on the answer it was attached to, and paragraphs typed outside the
 * boxes, each after the answer it follows. The file is kept as uploaded, so the review page reads
 * these from it and nothing new is stored.
 */

export interface WordComment {
  author: string;
  text: string;
  /** The requirement whose box the comment is on, or follows; null before the first box. */
  on: string | null;
}

export interface LooseWords {
  text: string;
  /** The requirement whose box it was typed after; null before the first box. */
  after: string | null;
}

export interface WordExtras {
  comments: WordComment[];
  loose: LooseWords[];
}

/** The author the app's own comments carry (word.ts): they went out with the file and aren't news coming back. */
export const APP_AUTHOR = "TSI RFX";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
type XNode = { nodeType: number; localName?: string | null; namespaceURI?: string | null; childNodes: ArrayLike<XNode>; getAttributeNS?(ns: string, n: string): string; getAttribute?(n: string): string | null; data?: string };
const isW = (n: XNode, name: string) => n.nodeType === 1 && n.localName === name && n.namespaceURI === W;
const attr = (n: XNode, name: string) => n.getAttributeNS?.(W, name) || n.getAttribute?.(`w:${name}`) || "";
const kids = (n: XNode) => Array.from(n.childNodes);

/** A node's words as they'd print with tracked changes accepted: deletions out. */
function words(n: XNode): string {
  let out = "";
  for (const c of kids(n)) {
    if (c.nodeType !== 1 || isW(c, "del") || isW(c, "delText") || isW(c, "instrText")) continue;
    if (isW(c, "t")) out += kids(c).map((t) => t.data ?? "").join("");
    else if (isW(c, "tab")) out += " ";
    else out += words(c);
  }
  return out;
}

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
  let current: string | null = null;
  const walk = (n: XNode, inBox: string | null) => {
    for (const c of kids(n)) {
      if (c.nodeType !== 1) continue;
      if (isW(c, "commentRangeStart") || isW(c, "commentReference")) {
        const id = attr(c, "id");
        if (!anchors.has(id)) anchors.set(id, inBox ?? current);
        continue;
      }
      if (isW(c, "sdt")) {
        const target = tagOf(c);
        if (target) {
          current = target;
          walk(c, target);
          continue;
        }
      }
      if (isW(c, "p") && !inBox) {
        const text = words(c).replace(/\s+/g, " ").trim();
        if (text && !known(text)) loose.push({ text, after: current });
      }
      walk(c, inBox);
    }
  };
  walk(doc.documentElement, null);

  const comments: WordComment[] = [];
  const commentsXml = await zip.file("word/comments.xml")?.async("string");
  if (commentsXml) {
    for (const c of kids(parse(commentsXml).documentElement)) {
      if (!isW(c, "comment")) continue;
      const author = attr(c, "author").trim() || "Someone";
      if (author === APP_AUTHOR) continue;
      const text = kids(c)
        .filter((p) => isW(p, "p"))
        .map((p) => words(p).trim())
        .filter(Boolean)
        .join("\n");
      if (text) comments.push({ author, text, on: anchors.get(attr(c, "id")) ?? null });
    }
  }
  return { comments, loose };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The words an RFP's working copy writes outside the boxes (word.ts): the cover (the RFP's name,
 * its buyer and the instructions), the RFP's headings, each question's line and the line under it.
 * A person's own words are anything else.
 */
export function appWords(db: Db, rfp: { rfp_id: string; rfp_name: string; issuer_name: string }): (text: string) => boolean {
  const rows = db.select({ text: requirements.requirement_text }).from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all();
  const exact = new Set([...rows.map((r) => norm(r.text)), norm(rfp.rfp_name), norm(rfp.issuer_name)]);
  return (text) => {
    const t = norm(text);
    if (exact.has(t)) return true;
    // "3.3.1 · Describe how…": the question's own words after its label.
    const dot = t.indexOf(" · ");
    if (dot >= 0 && exact.has(t.slice(dot + 3))) return true;
    return /^(Version \d+, |No answer yet: |Working copy, \d{4}-\d{2}-\d{2}\.$|Edit the answers in their boxes|The app's notes on the words are Word comments|Answer \S+$)/.test(t);
  };
}
