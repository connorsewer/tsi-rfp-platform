/**
 * D-060. Formatting in answer and library text, stored as plain text with light marks so
 * every reader that wants plain text still gets it: **bold**, *italic*, lines that start
 * with "• " (or "- ") are bullets, lines that start with "1. " are numbered, two spaces of
 * indent per level. A blank line ends a paragraph; a single newline is a line break inside
 * one. Pure and client-safe: the editor, the pages, Word and the checks all read it here.
 */

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
}
export interface ListItem {
  text: string;
  children: ListBlock[];
}
export interface ListBlock {
  type: "list";
  ordered: boolean;
  start: number;
  items: ListItem[];
}
export type Block = { type: "p"; text: string } | ListBlock;

/** Bold, then italic. Marks never cross a line, need a letter next to them on the inside, and italic can't sit inside a word. */
const EMPHASIS =
  /\*\*\*(?=[^\s*])([^\n*]*?[^\s*])\*\*\*(?!\*)|\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?!\*)|(?<![\p{L}\p{N}*\\])\*(?=[^\s*])([^\n*]*?[^\s*])\*(?![\p{L}\p{N}*])/gu;
const LIST_LINE = /^( *)(?:([•-])|(\d{1,3})[.)])[ \t]+(.*)$/;

export function parseInline(text: string, marks: Omit<Span, "text"> = {}): Span[] {
  const out: Span[] = [];
  const push = (s: Span) => {
    if (!s.text) return;
    const prev = out.at(-1);
    if (prev && !!prev.bold === !!s.bold && !!prev.italic === !!s.italic) prev.text += s.text;
    else out.push(s);
  };
  let last = 0;
  for (const m of text.matchAll(EMPHASIS)) {
    const at = m.index ?? 0;
    push({ text: text.slice(last, at), ...marks });
    const [inner, add] = m[1] !== undefined ? [m[1], { bold: true, italic: true }] : m[2] !== undefined ? [m[2], { bold: true }] : [m[3], { italic: true }];
    for (const s of parseInline(inner, { ...marks, ...add })) push(s);
    last = at + m[0].length;
  }
  push({ text: text.slice(last), ...marks });
  return out;
}

/** The words without the bold and italic marks. Bullets and numbers stay: they read fine as text. */
export function plainText(md: string): string {
  return md
    .split("\n")
    .map((line) => parseInline(line).map((s) => s.text).join(""))
    .join("\n");
}

/** The words the checks read: no marks and no list bullets or numbers, so "1." isn't read as a figure. */
export function proseText(md: string): string {
  return plainText(md).replace(/^( *)(?:[•-]|\d{1,3}[.)])[ \t]+/gm, "$1");
}

/**
 * A search snippet, flattened to one line. FTS cuts the body anywhere, so a snippet can hold one
 * half of a bold or italic pair; those orphan stars go too, but a star between spaces or inside
 * a word ("5 * 3", "rate*s") stays.
 */
export function snippetText(snippet: string): string {
  return proseText(snippet)
    .replace(/\*{2,3}/g, "")
    .replace(/(?<![\p{L}\p{N}])\*(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}.,;:!?)])\*(?![\p{L}\p{N}])/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export const hasFormatting = (md: string) => new RegExp(EMPHASIS.source, "u").test(md) || md.split("\n").some((l) => LIST_LINE.test(l));

/** Blocks for rendering: paragraphs keep their single newlines; list lines become (nested) lists. */
export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let stack: ListBlock[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", text: para.join("\n") });
    para = [];
  };
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    const m = LIST_LINE.exec(line);
    if (!line.trim()) {
      flush();
      stack = [];
      continue;
    }
    if (!m) {
      stack = [];
      para.push(line);
      continue;
    }
    flush();
    const ordered = m[3] !== undefined;
    const depth = Math.min(Math.floor(m[1].length / 2), stack.length);
    const item: ListItem = { text: m[4], children: [] };
    stack = stack.slice(0, depth + 1);
    const here = stack[depth];
    if (here && here.ordered === ordered) {
      here.items.push(item);
    } else {
      const list: ListBlock = { type: "list", ordered, start: ordered ? Number(m[3]) : 1, items: [item] };
      if (depth === 0) blocks.push(list);
      else stack[depth - 1].items.at(-1)!.children.push(list);
      stack[depth] = list;
    }
    stack = stack.slice(0, depth + 1);
  }
  flush();
  return blocks;
}

// ------------------------------------------------------------------ the editor's document

/** The subset of a ProseMirror (Tiptap) JSON document the editor produces. */
export interface PMNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string }>;
  content?: PMNode[];
}

/** Splits text that holds atoms (citation markers) the editor shows as pills. */
export type AtomSplit = (text: string) => Array<string | { raw: string; label: string }>;

function inlineNodes(text: string, atoms?: AtomSplit): PMNode[] {
  const out: PMNode[] = [];
  text.split("\n").forEach((line, i) => {
    if (i > 0) out.push({ type: "hardBreak" });
    for (const s of parseInline(line)) {
      const marks = [...(s.bold ? [{ type: "bold" }] : []), ...(s.italic ? [{ type: "italic" }] : [])];
      for (const part of atoms ? atoms(s.text) : [s.text]) {
        if (typeof part !== "string") out.push({ type: "citation", attrs: part });
        else if (part) out.push({ type: "text", text: part, ...(marks.length ? { marks } : {}) });
      }
    }
  });
  return out;
}

function listNode(list: ListBlock, atoms?: AtomSplit): PMNode {
  return {
    type: list.ordered ? "orderedList" : "bulletList",
    ...(list.ordered ? { attrs: { start: list.start } } : {}),
    content: list.items.map((it) => ({
      type: "listItem",
      content: [{ type: "paragraph", content: inlineNodes(it.text, atoms) }, ...it.children.map((c) => listNode(c, atoms))],
    })),
  };
}

export function mdToDoc(md: string, atoms?: AtomSplit): PMNode {
  const blocks = parseBlocks(md);
  const content = blocks.map((b) => (b.type === "p" ? { type: "paragraph", content: inlineNodes(b.text, atoms) } : listNode(b, atoms)));
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

const WRAP = (s: Span) => (s.bold && s.italic ? "***" : s.bold ? "**" : s.italic ? "*" : "");

/** Spans back to marks. Spaces at a span's edges move outside its marks, so the marks parse again. */
export function spansToMd(spans: Span[]): string {
  const merged: Span[] = [];
  for (const s of spans) {
    const prev = merged.at(-1);
    if (prev && !!prev.bold === !!s.bold && !!prev.italic === !!s.italic) prev.text += s.text;
    else if (s.text) merged.push({ ...s });
  }
  return merged
    .map((s) => {
      const w = WRAP(s);
      if (!w) return s.text;
      return s.text
        .split("\n")
        .map((line) => {
          const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(line)!;
          return m[2] ? `${m[1]}${w}${m[2]}${w}${m[3]}` : line;
        })
        .join("\n");
    })
    .join("");
}

function inlineToMd(nodes: PMNode[] = []): string {
  const spans: Span[] = [];
  for (const n of nodes) {
    if (n.type === "hardBreak") spans.push({ text: "\n" });
    else if (n.type === "citation") spans.push({ text: String(n.attrs?.raw ?? "") });
    else if (n.type === "text") {
      const has = (t: string) => !!n.marks?.some((m) => m.type === t);
      spans.push({ text: n.text ?? "", bold: has("bold"), italic: has("italic") });
    }
  }
  return spansToMd(spans);
}

function listToMd(list: PMNode, depth: number): string {
  const ordered = list.type === "orderedList";
  const start = Number(list.attrs?.start ?? 1) || 1;
  const pad = "  ".repeat(depth);
  return (list.content ?? [])
    .map((li, i) => {
      const parts = li.content ?? [];
      const words = parts
        .filter((p) => p.type === "paragraph")
        .map((p) => inlineToMd(p.content).replace(/\n/g, " "))
        .join(" ");
      const nested = parts.filter((p) => p.type === "bulletList" || p.type === "orderedList").map((p) => `\n${listToMd(p, depth + 1)}`);
      return `${pad}${ordered ? `${start + i}. ` : "• "}${words}${nested.join("")}`;
    })
    .join("\n");
}

/** The editor's document as stored text. Lists sit one newline from their neighbours, paragraphs a blank line. */
export function docToMd(doc: PMNode): string {
  let out = "";
  let prevList = false;
  for (const b of doc.content ?? []) {
    const isList = b.type === "bulletList" || b.type === "orderedList";
    const s = isList ? listToMd(b, 0) : inlineToMd(b.content);
    if (out) out += isList || prevList ? "\n" : "\n\n";
    out += s;
    prevList = isList;
  }
  return out.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
}
