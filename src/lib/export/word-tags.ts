import type { BuyerRef } from "@/lib/extract/row-name";
import JSZip from "jszip";

/**
 * The round-trip key. Every answer or library entry in an exported Word document sits in
 * a content control (`w:sdt`) whose tag names what it is and which version was exported:
 *
 *   tsi:r:<requirement_id>:<version>:<w|s>   an RFP answer (version 0: nothing written yet)
 *   tsi:c:<content_item_id>:<version>:<w|s>  a library entry
 *   tsi:p:<rfp_id>:<field>:<hash>            D-277: a line of the branded proposal (proposal/word-fields.ts),
 *                                            with a fingerprint of the words it printed
 *
 * `w` is a working copy: citation markers are shortened to [S1], [S2; S3] and come back
 * as the full ids. `s` is a clean copy: markers are left out, so a re-upload compares
 * against the text without them. Word keeps a control's tag through editing, copy and
 * Track Changes; the control is locked against deletion, not against typing.
 */

export type TagTarget = "response_item" | "content_item";
export type TagMode = "w" | "s";
export interface Tag {
  target_type: TagTarget;
  target_id: string;
  version: number;
  mode: TagMode;
}

/** D-277. A proposal line's control: the RFP, the line (a field key) and the fingerprint of the words it printed. */
export interface FieldTag {
  target_type: "proposal_field";
  rfp_id: string;
  field: string;
  hash: string;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TAG = new RegExp(`^tsi:([rc]):(${UUID}):(\\d+):([ws])$`);
const FIELD_TAG = new RegExp(`^tsi:p:(${UUID}):([a-z_]{1,40}):([0-9a-f]{1,64})$`);

export function formatTag(t: Tag): string {
  return `tsi:${t.target_type === "response_item" ? "r" : "c"}:${t.target_id}:${t.version}:${t.mode}`;
}

export const formatFieldTag = (t: Omit<FieldTag, "target_type">) => `tsi:p:${t.rfp_id}:${t.field}:${t.hash}`;

export function parseTag(value: string): Tag | null {
  const m = TAG.exec(value.trim());
  if (!m) return null;
  return { target_type: m[1] === "r" ? "response_item" : "content_item", target_id: m[2], version: Number(m[3]), mode: m[4] as TagMode };
}

export function parseFieldTag(value: string): FieldTag | null {
  const m = FIELD_TAG.exec(value.trim());
  return m ? { target_type: "proposal_field", rfp_id: m[1], field: m[2], hash: m[3] } : null;
}

/** The drafter's marker: `[<id>; <id>]` after a sentence (see components/write/citations.ts). */
const MARKER = new RegExp(`\\s?\\[(${UUID}(?:\\s*[;,]\\s*${UUID})*)\\]`, "g");
const SHORT = /\[(S\d+(?:\s*[;,]\s*S\d+)*)\]/g;
/** The short form with the space before it, as MARKER takes the long form's. */
const SHORT_WITH_SPACE = /\s?\[S\d+(?:\s*[;,]\s*S\d+)*\]/g;

/** Cited ids in order of first appearance: S1 is the first. The same text always gives the same numbering. */
export function citedOrder(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MARKER)) for (const id of m[1].split(/[;,]/).map((s) => s.trim())) if (!out.includes(id)) out.push(id);
  return out;
}

/** Clean copy: the markers taken out, e.g. before an approved answer goes into the library (D-028). */
export function stripMarkers(text: string): string {
  return text.replace(MARKER, "").replace(/[ \t]+\n/g, "\n").trim();
}

/** Working copy: `[<uuid>; <uuid>]` becomes `[S1; S2]`, readable in Word. */
export function shortenMarkers(text: string): string {
  const order = citedOrder(text);
  return text.replace(MARKER, (whole, ids: string) => {
    const lead = whole.startsWith(" ") ? " " : "";
    return `${lead}[${ids.split(/[;,]/).map((id) => `S${order.indexOf(id.trim()) + 1}`).join("; ")}]`;
  });
}

/** Back from Word: `[S1; S2]` becomes the ids the base version cited. A number the base never had stays as typed. */
export function restoreMarkers(text: string, base: string): string {
  const order = citedOrder(base);
  return text.replace(SHORT, (whole, refs: string) => {
    const ids = refs.split(/[;,]/).map((r) => order[Number(r.trim().slice(1)) - 1]);
    return ids.every(Boolean) ? `[${ids.join("; ")}]` : whole;
  });
}

/** The markers taken out, and every other character as it was. */
export const unmarked = (text: string): string => text.replace(MARKER, "");

/** Clean copy: no markers at all, paragraphs kept. */
export function withoutMarkers(text: string): string {
  return unmarked(text)
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n");
}

/** What a person sees as "the same words": line endings, trailing spaces and blank-line runs don't count. */
export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The key two texts share when they carry the same words: citation markers (the ids or
 * [S1; S2]) out, NFKC, every run of whitespace as one space, curly quotes and primes as straight
 * ones, the dashes as "-". Case and the rest of the punctuation count. Whose words an answer
 * carries (lib/draft/authorship.ts) compares these, so a trip through Word, which curls quotes
 * and turns a hyphen into a dash, still reads as the same words.
 */
export function sameWordsKey(text: string): string {
  return text
    .replace(MARKER, "")
    .replace(SHORT_WITH_SPACE, "")
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/\s+/g, " ")
    // NFKC writes a double prime as two primes; it folds to a straight double quote, as ″ does.
    .replace(/′′/g, '"')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐‑‒–—―]/g, "-")
    .trim();
}

export const answerTitle = (label: BuyerRef | null) => (label ? `Answer ${label}` : "Answer");

/** The text a document carries for an item, given the item's words and the copy's mode. */
export function textForMode(text: string, mode: TagMode): string {
  return normalizeText(mode === "w" ? shortenMarkers(text) : withoutMarkers(text));
}

/**
 * The `docx` package has no content control, so the builder writes a marker paragraph
 * before and after each item and `wrapControls` turns each pair into a `w:sdt` after packing.
 */
export const START = (tag: string, alias: string) => `⟦TSI-START ${tag} ${alias.replace(/[⟦⟧]/g, "")}⟧`;
export const END = "⟦TSI-END⟧";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A whole paragraph (`<w:p>…</w:p>`) holding `needle`, without crossing into the next one. */
const paragraphHolding = (needle: string) => new RegExp(`<w:p\\b(?:(?!</w:p>)[\\s\\S])*?${needle}(?:(?!</w:p>)[\\s\\S])*?</w:p>`, "g");

const CONTROL = /<w:sdt><w:sdtPr>((?:(?!<\/w:sdtPr>)[\s\S])*)<\/w:sdtPr><w:sdtContent>((?:(?!<\/w:sdtContent>)[\s\S])*)<\/w:sdtContent><\/w:sdt>/g;
const HAS_TEXT = /<w:t(?:\s[^>]*)?>[^<]*\S[^<]*<\/w:t>/;
export const PLACEHOLDER = "Write the answer here.";

/**
 * An empty box shows grey placeholder words, as Word's own controls do. Without them Word
 * can collapse the empty box to nothing, and what a person types lands beside it, not in it.
 * Clicking the words selects them, so typing replaces them inside the box; upload.ts
 * reads a box still showing them as empty.
 */
const placeholder = (pr: string) =>
  `<w:sdt><w:sdtPr>${pr}<w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:rPr><w:color w:val="8A94A3"/></w:rPr><w:t>${PLACEHOLDER}</w:t></w:r></w:p></w:sdtContent></w:sdt>`;

/**
 * D-204: each comment's paragraph id set to its key (comments/word.ts), on its last paragraph as
 * Word reads it, and the thread links in commentsExtended.xml moved to match. Comments without a
 * key (the app's notes) keep what the package gave them.
 */
async function keyComments(zip: JSZip, keys: ReadonlyMap<number, string>): Promise<void> {
  const comments = zip.file("word/comments.xml");
  if (!keys.size || !comments) return;
  const moved = new Map<string, string>();
  let xml = await comments.async("string");
  xml = xml.replace(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g, (whole, attrs: string, inner: string) => {
    const id = Number(/w:id="(\d+)"/.exec(attrs)?.[1]);
    const key = keys.get(id);
    if (key === undefined) return whole;
    const last = inner.lastIndexOf("<w:p");
    const open = /^<w:p(?=[\s>/])([^>]*)>/.exec(inner.slice(last));
    if (last < 0 || !open) return whole;
    const old = /w14:paraId="([0-9A-F]{8})"/i.exec(open[1])?.[1];
    if (old) moved.set(old.toUpperCase(), key);
    const rest = open[1].replace(/\s*w14:(?:paraId|textId)="[^"]*"/g, "");
    return `<w:comment${attrs}>${inner.slice(0, last)}<w:p${rest} w14:paraId="${key}" w14:textId="${key}">${inner.slice(last + open[0].length)}</w:comment>`;
  });
  zip.file("word/comments.xml", xml);
  const ext = zip.file("word/commentsExtended.xml");
  if (ext && moved.size) {
    const linked = (await ext.async("string")).replace(/(w15:paraId(?:Parent)?=")([0-9A-Fa-f]{8})"/g, (whole, lead: string, id: string) => {
      const key = moved.get(id.toUpperCase());
      return key ? `${lead}${key}"` : whole;
    });
    zip.file("word/commentsExtended.xml", linked);
  }
}

export async function wrapControls(docx: Buffer, commentKeys: ReadonlyMap<number, string> = new Map()): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  await keyComments(zip, commentKeys);
  const file = zip.file("word/document.xml");
  if (!file) throw new Error("wrapControls: no word/document.xml");
  let xml = await file.async("string");
  let id = 7100;
  xml = xml.replace(paragraphHolding("⟦TSI-START ([^ ⟧]+) ([^⟧]*)⟧"), (_p, tag: string, alias: string) => {
    const name = alias.replace(/&amp;/g, "&").trim() || "Answer";
    return `<w:sdt><w:sdtPr><w:alias w:val="${esc(name)}"/><w:tag w:val="${esc(tag)}"/><w:id w:val="${id++}"/><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>`;
  });
  xml = xml.replace(paragraphHolding(END), "</w:sdtContent></w:sdt>");
  xml = xml.replace(CONTROL, (whole, pr: string, content: string) => (HAS_TEXT.test(content) ? whole : placeholder(pr)));
  zip.file("word/document.xml", xml);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** For reading a change: both sides numbered by the base text's order, so a moved citation reads as moved, not renumbered. */
export function displayMarkers(text: string, base: string): string {
  const order = citedOrder(base);
  return text.replace(MARKER, (whole, ids: string) => {
    const lead = whole.startsWith(" ") ? " " : "";
    return `${lead}[${ids
      .split(/[;,]/)
      .map((id) => {
        const i = order.indexOf(id.trim());
        return i >= 0 ? `S${i + 1}` : "source";
      })
      .join("; ")}]`;
  });
}

/** The preview's numbering: the base's sources first, then any the proposal adds. Both sides of a change and its edit read the same way. */
export function changeOrder(base: string, proposed: string): string[] {
  const order = citedOrder(base);
  for (const id of citedOrder(proposed)) if (!order.includes(id)) order.push(id);
  return order;
}

/** `[<uuid>]` as `[S1]` by a given order, for a change a person reads and edits. */
export function numberedMarkers(text: string, order: string[]): string {
  return text.replace(MARKER, (whole, ids: string) => {
    const lead = whole.startsWith(" ") ? " " : "";
    return `${lead}[${ids.split(/[;,]/).map((id) => `S${order.indexOf(id.trim()) + 1}`).join("; ")}]`;
  });
}

/** Back from the preview: `[S1]` becomes the id it stood for. A number with no source stays as typed. */
export function unnumberedMarkers(text: string, order: string[]): string {
  return text.replace(SHORT, (whole, refs: string) => {
    const ids = refs.split(/[;,]/).map((r) => order[Number(r.trim().slice(1)) - 1]);
    return ids.every(Boolean) ? `[${ids.join("; ")}]` : whole;
  });
}
