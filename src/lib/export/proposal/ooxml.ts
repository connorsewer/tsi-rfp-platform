/**
 * D-177. Small, pure helpers for editing a Word package's XML as text: the top-level blocks of a
 * body, a paragraph's style and words, and replacing words that Word has split across runs.
 * The proposal templates are Nikki's files; nothing here rebuilds them, it only fills them.
 */

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export type BlockKind = "p" | "tbl" | "sdt" | "sectPr";
export interface Block {
  kind: BlockKind;
  xml: string;
}

const OPEN = /<(\/?)(w:p|w:tbl|w:sdt|w:sectPr)\b[^>]*?(\/?)>/g;

/** The body's top-level blocks in order: paragraphs, tables, controls and the closing section properties. */
function topLevel(bodyInner: string): Block[] {
  const blocks: Block[] = [];
  let depth = 0;
  let start = 0;
  let kind: BlockKind = "p";
  for (const m of bodyInner.matchAll(OPEN)) {
    const [whole, close, tag, self] = m;
    const at = m.index ?? 0;
    if (self) {
      if (depth === 0) blocks.push({ kind: tag.slice(2) as BlockKind, xml: whole });
      continue;
    }
    if (!close) {
      // `<w:pPr>` and `<w:pStyle>` don't match: the tag must end right after its name.
      if (depth === 0) {
        start = at;
        kind = tag.slice(2) as BlockKind;
      }
      depth++;
    } else {
      depth--;
      if (depth === 0) blocks.push({ kind, xml: bodyInner.slice(start, at + whole.length) });
    }
  }
  return blocks;
}

/** Splits `word/document.xml` into what comes before the body's blocks, the blocks, and what follows them. */
export function splitBody(documentXml: string): { head: string; blocks: Block[]; tail: string } {
  const open = documentXml.indexOf("<w:body>");
  const close = documentXml.lastIndexOf("</w:body>");
  if (open < 0 || close < 0) throw new Error("This template has no document body.");
  const inner = documentXml.slice(open + "<w:body>".length, close);
  return { head: documentXml.slice(0, open + "<w:body>".length), blocks: topLevel(inner), tail: documentXml.slice(close) };
}

export const joinBody = (parts: { head: string; blocks: Block[]; tail: string }) => parts.head + parts.blocks.map((b) => b.xml).join("") + parts.tail;

export const styleOf = (xml: string): string | null => /<w:pStyle w:val="([^"]+)"/.exec(xml)?.[1] ?? null;

/** A paragraph's (or table's) words, unescaped, field codes left out. */
export function textOf(xml: string): string {
  let out = "";
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)) out += unesc(m[1]);
  return out;
}

export const hasSectionBreak = (b: Block) => b.kind === "sectPr" || (b.kind === "p" && b.xml.includes("<w:sectPr"));
export const hasField = (xml: string) => xml.includes("<w:fldChar");

const T = /<w:t(\s[^>]*)?>([^<]*)<\/w:t>/g;

/**
 * Replaces `find` with `replace` in one paragraph's words, wherever it falls, even when Word has
 * split it across several runs. The replacement takes the formatting of the run it starts in;
 * the rest of the matched words are taken out of the runs that held them. Every occurrence.
 */
export function replaceInParagraph(xml: string, find: string | RegExp, replace: (match: string) => string): string {
  for (let guard = 0; guard < 50; guard++) {
    const nodes = [...xml.matchAll(T)].map((m) => ({ at: m.index ?? 0, len: m[0].length, attrs: m[1] ?? "", text: unesc(m[2]) }));
    const whole = nodes.map((n) => n.text).join("");
    let start: number;
    let matched: string;
    if (typeof find === "string") {
      start = whole.indexOf(find);
      matched = find;
    } else {
      const re = new RegExp(find.source, find.flags.replace("g", ""));
      const m = re.exec(whole);
      start = m ? m.index : -1;
      matched = m ? m[0] : "";
    }
    if (start < 0 || !matched) return xml;
    const end = start + matched.length;
    const value = replace(matched);
    // New words for each node the match touches.
    let offset = 0;
    const edits: Array<{ at: number; len: number; xml: string }> = [];
    let placed = false;
    for (const n of nodes) {
      const from = offset;
      const to = offset + n.text.length;
      offset = to;
      if (to <= start || from >= end) continue;
      const keepBefore = n.text.slice(0, Math.max(0, start - from));
      const keepAfter = n.text.slice(Math.max(0, Math.min(n.text.length, end - from)));
      const words = keepBefore + (placed ? "" : value) + keepAfter;
      placed = true;
      edits.push({ at: n.at, len: n.len, xml: `<w:t xml:space="preserve">${esc(words)}</w:t>` });
    }
    for (const e of edits.reverse()) xml = xml.slice(0, e.at) + e.xml + xml.slice(e.at + e.len);
    if (value.includes(matched)) return xml;
  }
  return xml;
}

/** Sets (or adds) a paragraph's style. */
export function withStyle(xml: string, style: string | null): string {
  if (style === null) return xml.replace(/<w:pStyle w:val="[^"]+"\/>/, "");
  if (/<w:pStyle w:val="[^"]+"\/>/.test(xml)) return xml.replace(/<w:pStyle w:val="[^"]+"\/>/, `<w:pStyle w:val="${style}"/>`);
  if (/<w:pPr>/.test(xml)) return xml.replace("<w:pPr>", `<w:pPr><w:pStyle w:val="${style}"/>`);
  return xml.replace(/<w:p(\s[^>]*)?>/, (open) => `${open}<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`);
}

/** The words of a paragraph emptied, its properties and any drawing kept (a blank line where an instruction was). */
export function blanked(xml: string): string {
  return xml.replace(/<w:r\b(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, (run) => (run.includes("<w:drawing") || run.includes("<w:sectPr") ? run : ""));
}

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** A line break before this run's words. */
  br?: boolean;
  /** D-653: the run's Word character style (TSI Character Style Dark Blue). */
  style?: string;
}

/**
 * D-653: run properties in a character style. The style comes first, as Word's schema orders them,
 * and a colour of the run's own goes, or it would hide the style's colour.
 */
function inRunStyle(rPr: string, style: string | undefined): string {
  if (!style) return rPr;
  const rest = rPr.replace(/^<w:rPr>|<\/w:rPr>$/g, "").replace(/<w:rStyle\b[^>]*\/>|<w:color\b[^>]*\/>/g, "");
  return `<w:rPr><w:rStyle w:val="${style}"/>${rest}</w:rPr>`;
}

function runXml(r: Run): string {
  const rPr = inRunStyle(r.bold || r.italic ? `<w:rPr>${r.bold ? "<w:b/><w:bCs/>" : ""}${r.italic ? "<w:i/><w:iCs/>" : ""}</w:rPr>` : "", r.style);
  return `<w:r>${rPr}${r.br ? "<w:br/>" : ""}${r.text ? `<w:t xml:space="preserve">${esc(r.text)}</w:t>` : ""}</w:r>`;
}

/** A paragraph in one of the template's styles. `ind` is a hanging indent for a typed list number. */
export function paragraph(style: string | null, runs: Run[], opts: { ind?: { left: number; hanging: number } } = {}): string {
  const ind = opts.ind ? `<w:ind w:left="${opts.ind.left}" w:hanging="${opts.ind.hanging}"/>` : "";
  const pPr = style || ind ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${ind}</w:pPr>` : "";
  return `<w:p>${pPr}${runs.map(runXml).join("")}</w:p>`;
}

/** XML can't hold some characters; Word refuses the whole file over one (word.ts `xmlSafe`). */
export function xmlChars(t: string): string {
  return t
    .replace(/[\v\f]/g, "\n")
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F￾￿]/g, "")
    .toWellFormed();
}

/**
 * A paragraph's look, taken from the template's own sample of it: its paragraph properties and
 * the formatting of its first run. New paragraphs made from it match the sample exactly, direct
 * formatting included (the TSI Canada and DebtNext question lines are bold body text, not a style).
 */
export interface Proto {
  pPr: string;
  rPr: string;
}

export function protoFrom(xml: string): Proto {
  const pPr = /<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>/.exec(xml)?.[0] ?? "";
  const run = /<w:r\b[^>]*>((?:(?!<\/w:r>)[\s\S])*?)<\/w:r>/g;
  let rPr = "";
  for (const m of xml.matchAll(run)) {
    if (!m[1].includes("<w:t")) continue;
    rPr = /<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>/.exec(m[1])?.[0] ?? "";
    break;
  }
  // A paragraph mark's own run properties (`w:pPr/w:rPr`) stay; the run's become every run's.
  return { pPr, rPr };
}

export const styleProto = (style: string | null): Proto => ({ pPr: style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "", rPr: "" });

/** The same look in another style ("TSIBulletList1" to "TSIBulletList2"). */
export const restyled = (p: Proto, style: string): Proto => ({ ...p, pPr: p.pPr ? withStyle(`<w:p>${p.pPr}</w:p>`, style).slice(5, -6) : styleProto(style).pPr });

/** Puts an element into run properties after the ones Word wants before it (CT_RPr order). */
function addToRPr(rPr: string, el: string, name: string): string {
  if (new RegExp(`<w:${name}(\\s|/|>)`).test(rPr)) return rPr;
  if (!rPr) return `<w:rPr>${el}</w:rPr>`;
  const after = /<w:(?:rStyle|rFonts|b|bCs|i|iCs)\b[^>]*\/>/g;
  let at = "<w:rPr>".length;
  for (const m of rPr.matchAll(after)) {
    const tag = /<w:(\w+)/.exec(m[0])![1];
    const order = ["rStyle", "rFonts", "b", "bCs", "i", "iCs"];
    if (order.indexOf(tag) < order.indexOf(name)) at = (m.index ?? 0) + m[0].length;
  }
  return rPr.slice(0, at) + el + rPr.slice(at);
}

/** Puts a hanging indent into paragraph properties, after spacing (CT_PPr order). */
function withIndent(pPr: string, ind: { left: number; hanging: number }): string {
  const el = `<w:ind w:left="${ind.left}" w:hanging="${ind.hanging}"/>`;
  const body = (pPr || "<w:pPr></w:pPr>").replace(/<w:ind\b[^>]*\/>/, "");
  const next = /<w:(contextualSpacing|mirrorIndents|suppressOverlap|jc|textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)\b/.exec(body);
  const at = next ? next.index : body.length - "</w:pPr>".length;
  return body.slice(0, at) + el + body.slice(at);
}

export function protoParagraph(p: Proto, runs: Run[], opts: { ind?: { left: number; hanging: number } } = {}): string {
  const pPr = opts.ind ? withIndent(p.pPr, opts.ind) : p.pPr;
  const out = runs.map((r) => {
    let rPr = p.rPr;
    if (r.bold) rPr = addToRPr(addToRPr(rPr, "<w:b/>", "b"), "<w:bCs/>", "bCs");
    if (r.italic) rPr = addToRPr(addToRPr(rPr, "<w:i/>", "i"), "<w:iCs/>", "iCs");
    rPr = inRunStyle(rPr, r.style);
    return `<w:r>${rPr}${r.br ? "<w:br/>" : ""}${r.text ? `<w:t xml:space="preserve">${esc(r.text)}</w:t>` : ""}</w:r>`;
  });
  return `<w:p>${pPr}${out.join("")}</w:p>`;
}
