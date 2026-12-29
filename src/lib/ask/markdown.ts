/**
 * Ask's text is markdown with no HTML and no images, and only the
 * app's own pages render as links. This reads it into a few plain shapes the panel draws with
 * React, so nothing in it is ever set as HTML: a tag is text, an image is its alt text, a link to
 * another site is its words with the address beside them as plain text, and a bare address is
 * never made a link. Citations (`[[id]]`) become one piece per run of markers, holding only ids the
 * step's checked citations name, or, for the panel, every id marked (`"all"`): a live
 * answer draws its pills before the check, and a pill whose id the check didn't keep says so.
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "strong" | "em"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "cite"; ids: string[] };

export type Block = { t: "p" | "h"; c: Inline[] } | { t: "ul" | "ol"; items: Inline[][] } | { t: "pre"; v: string };

/** What a citation says when its record is gone, or the person can't see it, or the check didn't keep it (`sources.ts`). */
export const NOT_AVAILABLE = "Not available to you";

/** The ids a step's citation check kept, or every id marked. */
export type Cited = ReadonlySet<string> | "all";

/** A marked id as the records name it: a page path as written, a record id in lower case. */
export const citeId = (id: string) => (id.startsWith("/") ? id : id.toLowerCase());

/** A link the panel may follow: a page in this app, never another site or a scheme. */
export const appHref = (href: string): string | null => (/^\/(?![/\\])[^\s<>"'`]*$/.test(href) ? href : null);

const RULES: Array<[RegExp, (m: RegExpExecArray, cited: Cited) => Inline | null]> = [
  [/^`([^`\n]+)`/, (m) => ({ t: "code", v: m[1] })],
  // An image never loads: its alt text stays, as words.
  [/^!\[([^\]\n]*)\]\(([^)\s]*)[^)]*\)/, (m) => (m[1] ? { t: "text", v: m[1] } : null)],
  // D-653: an answer's word style draws as its words; its marks are not citations.
  [/^(?:\[\[run:[^\]\n]{0,60}\]\]|\[\[\/run\]\])/, () => null],
  [/^(?:\[\[[^[\]\s]{1,300}\]\])+/, (m, cited) => {
    const marked = [...m[0].matchAll(/\[\[([^[\]\s]{1,300})\]\]/g)].map((x) => x[1]);
    const ids = cited === "all" ? marked.map(citeId) : marked.filter((id) => cited.has(id) || cited.has(id.toLowerCase()));
    return ids.length ? { t: "cite", ids: [...new Set(ids)] } : null;
  }],
  [/^\[([^\]\n]+)\]\(([^)\s]*)[^)]*\)/, (m, cited) => {
    const href = appHref(m[2]);
    const words = inline(m[1], cited);
    return href ? { t: "link", href, c: words } : { t: "text", v: m[2] ? `${plainOf(words)} (${m[2]})` : plainOf(words) };
  }],
  [/^\*\*([^*\n]+?)\*\*/, (m, cited) => ({ t: "strong", c: inline(m[1], cited) })],
  [/^__([^_\n]+?)__/, (m, cited) => ({ t: "strong", c: inline(m[1], cited) })],
  [/^\*([^*\s][^*\n]*?)\*/, (m, cited) => ({ t: "em", c: inline(m[1], cited) })],
  [/^_([^_\s][^_\n]*?)_(?![A-Za-z0-9])/, (m, cited) => ({ t: "em", c: inline(m[1], cited) })],
];

const plainOf = (c: Inline[]): string => c.map((i) => ("v" in i ? i.v : "c" in i ? plainOf(i.c) : "")).join("");

/** One line of markdown as inline pieces. */
export function inline(text: string, cited: Cited): Inline[] {
  const out: Inline[] = [];
  const push = (v: string) => {
    const last = out.at(-1);
    if (last?.t === "text") last.v += v;
    else out.push({ t: "text", v });
  };
  let rest = text;
  while (rest) {
    let matched = false;
    if ("`![*_".includes(rest[0]))
      for (const [re, make] of RULES) {
        const m = re.exec(rest);
        if (!m) continue;
        const piece = make(m, cited);
        if (piece?.t === "text") push(piece.v);
        else if (piece) out.push(piece);
        rest = rest.slice(m[0].length);
        matched = true;
        break;
      }
    if (!matched) {
      const next = rest.slice(1).search(/[`![*_]/);
      const cut = next === -1 ? rest.length : next + 1;
      push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
  }
  return out;
}

const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;

/** A whole answer as blocks: paragraphs, headings (drawn as a bold line), lists and code. */
export function parseAnswer(markdown: string, cited: Cited = new Set()): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ t: "p", c: inline(para.join(" "), cited) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      blocks.push({ t: "pre", v: code.join("\n") });
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    const list = BULLET.exec(line) ? "ul" : NUMBER.exec(line) ? "ol" : null;
    if (!line.trim()) flush();
    else if (heading) {
      flush();
      blocks.push({ t: "h", c: inline(heading[1], cited) });
    } else if (list) {
      flush();
      const re = list === "ul" ? BULLET : NUMBER;
      const items: Inline[][] = [];
      for (; i < lines.length && re.test(lines[i]); i++) items.push(inline(re.exec(lines[i])![1], cited));
      i--;
      blocks.push({ t: list, items });
    } else para.push(line.trim());
  }
  flush();
  return blocks;
}

/** Every cited id in an answer's blocks, in the order a reader meets them (pills are numbered by first appearance). */
export function citesIn(blocks: readonly Block[]): string[] {
  const out: string[] = [];
  const walk = (pieces: readonly Inline[]) => {
    for (const p of pieces) {
      if (p.t === "cite") out.push(...p.ids);
      else if ("c" in p) walk(p.c);
    }
  };
  for (const b of blocks) {
    if (b.t === "p" || b.t === "h") walk(b.c);
    else if (b.t === "ul" || b.t === "ol") b.items.forEach(walk);
  }
  return out;
}
