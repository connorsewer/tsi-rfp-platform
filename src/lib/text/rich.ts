/**
 * D-060. Formatting in answer and library text, stored as plain text with light marks so
 * every reader that wants plain text still gets it: **bold**, *italic*, lines that start
 * with "• " (or "- ") are bullets, lines that start with "1. " are numbered, two spaces of
 * indent per level. A blank line ends a paragraph, and so does a single newline (D-280): TSI's
 * Word styles are paragraph styles, so a line is never a soft return inside a paragraph. Pure and client-safe: the editor, the pages, Word and the checks all read it here.
 * D-276: a line that starts with "# " is a heading, "## " a smaller one (Word's TSI Heading 1
 * and 2); D-334: "### " is TSI Heading 3, and deeper marks read as Heading 3.
 * D-653: words in a word style are `[[run:dark-blue]]Words[[/run]]`, inside one line, one word style at
 * a time; bold and italic sit inside or outside it.
 */

import { figureLine, figureOf, withoutFigures } from "@/lib/exhibits/figures";
import { characterStyle, OFFERED_STYLES, wordName, type CharacterStyleId, type OfferedStyleId } from "@/lib/export/styles/offered";
import { cellWords, placeCells, readSpans, rowSlots, writeSpans, type Merge } from "./table-spans";

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** D-653: the word style on these words (Dark blue, Light blue). */
  run?: CharacterStyleId;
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
/** A graphic placed in an answer (D-233): its own line, `[[figure:<exhibit_id>]]`. */
export interface FigureBlock {
  type: "figure";
  id: string;
}
/** D-276: a heading inside the text, its own line: `# Words` (level 1), `## Words` (level 2) or `### Words` (level 3, D-334). */
export type HeadingLevel = 1 | 2 | 3;
export interface HeadingBlock {
  type: "heading";
  level: HeadingLevel;
  text: string;
}
/**
 * D-278, D-653: a paragraph in an offered style that has a mark, its own line: `[[style:lead]] Words`.
 * Body text has no mark and the headings keep "#" (D-276).
 */
export type MarkedStyleId = Exclude<OfferedStyleId, "body" | "h1" | "h2" | "h3">;
export interface StyledBlock {
  type: "styled";
  style: MarkedStyleId;
  text: string;
}
/**
 * D-278. A table: one stored line per row, `| a | b |`, cells holding bold, italic and citations, a
 * line break inside a cell written `<br>` and a pipe `\|`. A `|---|---|` line under the first row
 * makes it the header row; without one the table is labels and values (a client reference), and
 * its first column reads bold. The library's own rows (`a | b`, no outer pipes, as the import
 * writes a Word table) read as a table too when two or more in a row have the same cells.
 * D-463: a merged cell's words sit in its first place; the places it covers are empty.
 */
export interface TableBlock {
  type: "table";
  header: boolean;
  rows: string[][];
  merges: Merge[];
}
export type Block = { type: "p"; text: string } | ListBlock | FigureBlock | HeadingBlock | StyledBlock | TableBlock;

/** Bold, then italic. Marks never cross a line, need a letter next to them on the inside, and italic can't sit inside a word. */
const EMPHASIS =
  /\*\*\*(?=[^\s*])([^\n*]*?[^\s*])\*\*\*(?!\*)|\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?!\*)|(?<![\p{L}\p{N}*\\])\*(?=[^\s*])([^\n*]*?[^\s*])\*(?![\p{L}\p{N}*])/gu;
/**
 * D-653: a word style's marks, `[[run:<id>]]` and `[[/run]]`. They never show: a reader that does
 * not go through parseInline removes them with this pattern (blanking them keeps offsets).
 */
export const RUN_TOKEN = /\[\[run:[^\]\n]{0,60}\]\]|\[\[\/run\]\]/g;
const sameMarks = (a: Omit<Span, "text">, b: Omit<Span, "text">) => !!a.bold === !!b.bold && !!a.italic === !!b.italic && a.run === b.run;
const LIST_LINE = /^( *)(?:([•-])|(\d{1,3})[.)])[ \t]+(.*)$/;
/**
 * "# " at the very start of a line, words after it: only a "#" first on its line, then a space.
 * "#1 ranked", a bare "# " and a "#" mid-sentence ("staff: # of FTEs") stay words. Which of the
 * other "# " lines are headings is `headingWords` (D-425).
 */
const HEADING_LINE = /^(#{1,6})[ \t]+(\S.*?)[ \t#]*$/u;
/** A figure: "40", "1,200", "99.9%", "3." or "3.1". */
const FIGURE = /^\d[\d,.%]*$/u;
/** A word with a small letter and no capital: "of", "e-mail", "x86", "overview". */
const smallWord = (word: string | undefined) => !!word && /\p{Ll}/u.test(word) && !/\p{Lu}/u.test(word);
/**
 * Words a full stop follows without ending a sentence ("Acme Inc. Annual Report", "Dr. Smith Bio",
 * "St. Paul Office"). The answer sentence rule (D-414) skips the same ones.
 */
export const ABBREVIATIONS: ReadonlySet<string> = new Set(["inc", "llc", "co", "corp", "ltd", "st", "no", "mr", "ms", "mrs", "dr", "jr", "sr", "vs", "etc", "approx"]);
/** A stop and the word before it, with two more words after: "uptime. It also". */
const STOP = /([\p{L}\p{N}%)]+)([.!?])(?=\s+\S+\s+\S)/gu;
/** A sentence ends inside the words: not after an abbreviation, a single letter ("U.S.") or a figure ("Phase 12."). */
function sentenceStop(text: string): boolean {
  for (const m of text.matchAll(STOP)) {
    const word = m[1].toLowerCase();
    // "Phase 12. Planning" numbers a part; a stop after a figure is not a sentence's end.
    if (m[2] === "." && (ABBREVIATIONS.has(word) || word.length === 1 || /^\d+$/.test(word))) continue;
    return true;
  }
  return false;
}
/** A heading is a title: longer than this, a "# " line is words. */
export const HEADING_MAX_WORDS = 12;

/**
 * D-425: whether the words after "# " read as a heading. They read as words, where "#" means
 * "number" or the line is a sentence, when:
 * - the first word is small (no capital letter): "# of FTEs: 40", "# e-mail", "# x86";
 * - the first word is a figure that stands alone or comes before a small word: "# 40", "# 40 staff", "# 3 of them";
 * - the line is longer than a title, or a sentence ends in it: "# myTSI keeps 99.9% uptime. It also ...".
 * A word with a capital in it is a heading even when it starts small ("# myTSI", "# eCommerce",
 * "# iPhone"), and so is a leading figure before a title ("# 2026 Pricing", "# 24/7 Support",
 * "# 3. Staffing Plan", "# 3.1 Staffing Plan").
 *
 * LEGACY PATH: rows saved before D-425 hold "# " lines that were never meant as headings, so this
 * rule still guesses. Every writer of a "# " line (the editor, a paste, a Word upload) refuses a
 * heading this rule would read as words (`unreadableHeading`), so a heading written today always
 * reads back as one. Follow-up: count and fix the old words lines, then retire the guess.
 */
export function headingWords(text: string): boolean {
  // D-653: a word style's marks are not words; a heading is a heading with or without colour.
  const words = text.replace(RUN_TOKEN, "").trim().split(/\s+/u);
  if (!words[0] || words.length > HEADING_MAX_WORDS) return false;
  if (FIGURE.test(words[0])) {
    if (words.length === 1 || smallWord(words[1])) return false;
  } else if (smallWord(words[0])) return false;
  // The stop test starts after a numbered title's "3." or "3.1".
  const rest = /^\d+(?:\.\d+)*\.?$/u.test(words[0]) ? words.slice(1).join(" ") : words.join(" ");
  return !sentenceStop(rest);
}

/**
 * D-425: the one plain line a writer of a heading says when the heading would read back as words,
 * naming the word to change; null when the heading reads back as a heading.
 */
export function unreadableHeading(text: string): string | null {
  const one = text.replace(RUN_TOKEN, "").replace(/\s*\n\s*/g, " ").trim();
  if (!one || headingWords(one)) return null;
  const words = one.split(/\s+/u);
  const capital = (word: string) => {
    // The word as the person sees it: no bold or italic marks, no quote or bracket around it.
    const w = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || word;
    return `A heading must start with a capital letter: change "${w}" to "${w.charAt(0).toLocaleUpperCase()}${w.slice(1)}".`;
  };
  if (FIGURE.test(words[0])) {
    if (words.length === 1) return `A heading needs words after "${words[0]}".`;
    if (smallWord(words[1])) return capital(words[1]);
  } else if (smallWord(words[0])) return capital(words[0]);
  return HEADING_TOO_LONG;
}

const HEADING_TOO_LONG = `A heading must be a short title of at most ${HEADING_MAX_WORDS} words, with no full stop inside.`;

/**
 * D-276, D-653: the paragraph styles the editor's Style menu offers (lib/export/styles/offered.ts): the
 * stored mark that starts the line, and the Word style each prints in. Body text is a plain paragraph.
 * The templates' table of contents lists only Word's own Heading 1 to 3; the TSI Heading styles have
 * no outline level, so they never show in it.
 */
const HEADING_MARKS: Partial<Record<OfferedStyleId, string>> = { body: "", h1: "# ", h2: "## ", h3: "### " };
export const PARAGRAPH_STYLES = OFFERED_STYLES.map((s) => ({ ...s, mark: HEADING_MARKS[s.id] ?? `[[style:${s.id}]] `, wordName: wordName(s) }));
export type ParagraphStyle = (typeof PARAGRAPH_STYLES)[number];
export type ParagraphStyleId = OfferedStyleId;
export const paragraphStyle = (id: ParagraphStyleId): ParagraphStyle => PARAGRAPH_STYLES.find((p) => p.id === id)!;
/** The Word style a heading level prints in. */
export const headingStyle = (level: HeadingLevel) => paragraphStyle(`h${level}`);
const isMarked = (id: string): id is MarkedStyleId => !(id in HEADING_MARKS) && PARAGRAPH_STYLES.some((p) => p.id === id);

/** A heading level from a count of "#" or a Word Heading number: 1, 2, or 3 for anything deeper. */
export const headingLevel = (n: number): HeadingLevel => (n <= 1 ? 1 : n === 2 ? 2 : 3);
const STYLE_LINE = /^\[\[style:([a-z0-9-]{1,40})\]\][ \t]*(\S.*?)[ \t]*$/;

/**
 * D-653: a line with a style mark, as its style and its words, or null for a line with no mark. A
 * mark whose id is not offered (retired, mistyped) gives a null style: the words read as Body text.
 */
export function paragraphStyleOf(line: string): { style: MarkedStyleId | null; text: string } | null {
  if (!line.startsWith("[[style:")) return null;
  const m = STYLE_LINE.exec(line);
  return m ? { style: isMarked(m[1]) ? m[1] : null, text: m[2] } : null;
}

/** D-278: the line as a styled paragraph, or null. */
function styledOf(line: string): StyledBlock | null {
  const s = paragraphStyleOf(line);
  return s?.style ? { type: "styled", style: s.style, text: s.text } : null;
}

const TABLE_RULE = /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;
const isRowLine = (line: string) => /^\s*\|.*\|\s*$/.test(line) && !TABLE_RULE.test(line);

/** D-278: a stored row's cells. */
export function tableCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|").replace(/<br\s*\/?>/gi, "\n"));
}

/** The library import's row (library-doc.ts): cells split by " | ", a row whose last cell is empty ending in " |". */
function libraryCells(line: string): string[] | null {
  if (!line.includes(" | ") || isRowLine(line)) return null;
  return (line.endsWith(" |") ? `${line} ` : line).split(" | ").map((c) => c.trim());
}

/** D-278: the table that starts at `lines[i]`, if one does, and the line after it. It takes two lines or more. */
export function tableAt(lines: readonly string[], i: number): { block: TableBlock; end: number } | null {
  if (isRowLine(lines[i])) {
    const rows: string[][] = [];
    let header = false;
    let j = i;
    for (; j < lines.length; j++) {
      if (j === i + 1 && TABLE_RULE.test(lines[j])) header = true;
      else if (isRowLine(lines[j])) rows.push(tableCells(lines[j]));
      else break;
    }
    return j - i >= 2 ? { block: { type: "table", header, ...readSpans(rows, header) }, end: j } : null;
  }
  const first = libraryCells(lines[i]);
  if (!first) return null;
  let j = i + 1;
  while (j < lines.length && libraryCells(lines[j])?.length === first.length) j++;
  if (j - i < 2) return null;
  // Two columns are labels and values; wider, the import's first row is the header.
  return { block: { type: "table", header: first.length > 2, rows: lines.slice(i, j).map((l) => libraryCells(l)!), merges: [] }, end: j };
}

const cellMd = (text: string) => text.trim().replace(/\|/g, "\\|").replace(/\n/g, "<br>");

/** D-278: a table as stored lines, every row as wide as the widest, its merged cells marked (D-463). */
export function tableMd(t: { header: boolean; rows: readonly (readonly string[])[]; merges?: readonly Merge[] }): string {
  const rows = writeSpans(t.rows, t.merges ?? []);
  const width = Math.max(1, ...rows.map((r) => r.length));
  const lines = rows.map((r) => `| ${Array.from({ length: width }, (_, c) => cellMd(r[c] ?? "")).join(" | ")} |`);
  if (t.header && lines.length) lines.splice(1, 0, `|${"---|".repeat(width)}`);
  return lines.join("\n");
}

/**
 * D-407: an RFP row's words cut into the stored tables (D-278 lines, two rows or more) and the words
 * between them. Only "| … |" lines count: the RFP's own words never read as the library's "a | b" rows.
 */
export function rfpBlocks(text: string): Array<{ type: "words"; text: string } | TableBlock> {
  const lines = text.split("\n");
  const out: Array<{ type: "words"; text: string } | TableBlock> = [];
  let words: string[] = [];
  const flush = () => {
    if (words.join("").trim()) out.push({ type: "words", text: words.join("\n").trim() });
    words = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const table = isRowLine(lines[i]) ? tableAt(lines, i) : null;
    if (!table) {
      words.push(lines[i]);
      continue;
    }
    flush();
    out.push(table.block);
    i = table.end - 1;
  }
  flush();
  return out;
}

/** D-407: whether an RFP row's words hold a stored table. */
export const holdsTable = (text: string) => rfpBlocks(text).some((b) => b.type === "table");

/**
 * D-407: an RFP row's words where a table can't be drawn (a question printed above its answer, a
 * spreadsheet cell, a match key): each table row a line of its filled cells, as the RFP's words read
 * before tables were kept. Words with no table come back unchanged.
 */
export function rowsAsWords(text: string): string {
  if (!text.includes("|") || !holdsTable(text)) return text;
  return rfpBlocks(text)
    .flatMap((b) => (b.type === "words" ? [b.text] : b.rows.map((r) => r.filter(Boolean).join(" ").replace(/\n/g, " ")).filter(Boolean)))
    .join("\n");
}

/**
 * D-278: the words with no table marks, for a reader that wants plain text: a stored row reads as
 * the library writes one ("a | b"), the header rule goes, a Lead loses its mark.
 */
function unmarkedLines(md: string): string[] {
  return md
    .split("\n")
    .filter((line) => !TABLE_RULE.test(line))
    .map((line) => (isRowLine(line) ? tableCells(line).map((c) => cellWords(c).replace(/\n/g, " ")).join(" | ") : (paragraphStyleOf(line)?.text ?? line)));
}

/** D-276: the line as a heading, or null. */
export function headingOf(line: string): HeadingBlock | null {
  const m = HEADING_LINE.exec(line);
  return m && headingWords(m[2]) ? { type: "heading", level: headingLevel(m[1].length), text: m[2] } : null;
}

/**
 * D-653: the text with the word style marks taken out, where each clean character was, and the
 * styled ranges in the clean text. A pair counts inside one line; an open mark while one is open,
 * a mark with no partner, an empty pair or an id that is not offered only goes.
 */
function withoutRuns(text: string): { clean: string; at: number[]; runs: Array<{ from: number; to: number; run: CharacterStyleId }> } {
  if (!text.includes("[[")) return { clean: text, at: Array.from({ length: text.length }, (_, i) => i), runs: [] };
  let clean = "";
  const at: number[] = [];
  const runs: Array<{ from: number; to: number; run: CharacterStyleId }> = [];
  let open: { from: number; id: string } | null = null;
  let last = 0;
  const keep = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      if (text[i] === "\n") open = null;
      clean += text[i];
      at.push(i);
    }
  };
  for (const m of text.matchAll(RUN_TOKEN)) {
    const i = m.index ?? 0;
    keep(last, i);
    last = i + m[0].length;
    if (m[0] !== "[[/run]]") {
      open ??= { from: clean.length, id: m[0].slice("[[run:".length, -2) };
      continue;
    }
    const run = open && characterStyle(open.id)?.id;
    if (open && run && clean.slice(open.from).trim()) runs.push({ from: open.from, to: clean.length, run });
    open = null;
  }
  keep(last, text.length);
  return { clean, at, runs };
}

/** Bold and italic as Signet read them before word styles (D-060). */
function emphasisSpans(text: string, marks: Omit<Span, "text"> = {}): Span[] {
  const out: Span[] = [];
  const push = (s: Span) => {
    if (!s.text) return;
    const prev = out.at(-1);
    if (prev && sameMarks(prev, s)) prev.text += s.text;
    else out.push(s);
  };
  let last = 0;
  for (const m of text.matchAll(EMPHASIS)) {
    const at = m.index ?? 0;
    push({ text: text.slice(last, at), ...marks });
    const [inner, add] = m[1] !== undefined ? [m[1], { bold: true, italic: true }] : m[2] !== undefined ? [m[2], { bold: true }] : [m[3], { italic: true }];
    for (const s of emphasisSpans(inner, { ...marks, ...add })) push(s);
    last = at + m[0].length;
  }
  push({ text: text.slice(last), ...marks });
  return out;
}

/**
 * The words as spans with their bold, italic and word style. D-653: the word style marks come out
 * first, bold and italic read as they did before, then the spans are cut where each word style starts and ends.
 */
export function parseInline(text: string): Span[] {
  const { clean, runs } = withoutRuns(text);
  const spans = emphasisSpans(clean);
  if (!runs.length) return spans;
  const hidden = emphasisMarks(clean).hidden;
  // Where each styled range starts and ends among the words that show.
  const shown: number[] = [];
  for (let i = 0, n = 0; i <= clean.length; i++) {
    shown.push(n);
    if (i < clean.length && !hidden[i]) n++;
  }
  const ranges = runs.map((r) => ({ from: shown[r.from], to: shown[r.to], run: r.run }));
  const out: Span[] = [];
  let pos = 0;
  for (const s of spans) {
    const cuts = [pos, ...ranges.flatMap((r) => [r.from, r.to]).filter((c) => c > pos && c < pos + s.text.length), pos + s.text.length].sort((a, b) => a - b);
    for (let k = 0; k < cuts.length - 1; k++) {
      const piece = s.text.slice(cuts[k] - pos, cuts[k + 1] - pos);
      if (!piece) continue;
      const run = ranges.find((r) => r.from <= cuts[k] && cuts[k] < r.to)?.run;
      const next: Span = { ...s, text: piece, ...(run ? { run } : {}) };
      const prev = out.at(-1);
      if (prev && sameMarks(prev, next)) prev.text += piece;
      else out.push(next);
    }
    pos += s.text.length;
  }
  return out;
}

function emphasisMarks(text: string): { hidden: boolean[]; bold: boolean[]; italic: boolean[] } {
  const n = text.length;
  const out = { hidden: Array<boolean>(n).fill(false), bold: Array<boolean>(n).fill(false), italic: Array<boolean>(n).fill(false) };
  const walk = (from: number, to: number, bold: boolean, italic: boolean) => {
    const slice = text.slice(from, to);
    for (const m of slice.matchAll(EMPHASIS)) {
      const at = from + (m.index ?? 0);
      const inner = m[1] ?? m[2] ?? m[3];
      const mark = m[1] !== undefined ? 3 : m[2] !== undefined ? 2 : 1;
      for (let i = 0; i < mark; i++) out.hidden[at + i] = out.hidden[at + m[0].length - 1 - i] = true;
      const b = bold || m[1] !== undefined || m[2] !== undefined;
      const it = italic || m[1] !== undefined || m[3] !== undefined;
      for (let i = at + mark; i < at + mark + inner.length; i++) [out.bold[i], out.italic[i]] = [b, it];
      walk(at + mark, at + mark + inner.length, b, it);
    }
  };
  walk(0, n, false, false);
  return out;
}

/**
 * D-277: each character's part in the bold and italic marks, for a reader that shows the stored
 * words as they are (a redline): the marks' own asterisks are `hidden`, the words between them bold or italic.
 * D-653: a word style's marks are hidden too.
 */
export function inlineMarks(text: string): { hidden: boolean[]; bold: boolean[]; italic: boolean[] } {
  const { clean, at } = withoutRuns(text);
  const inner = emphasisMarks(clean);
  const out = { hidden: Array<boolean>(text.length).fill(true), bold: Array<boolean>(text.length).fill(false), italic: Array<boolean>(text.length).fill(false) };
  at.forEach((i, k) => {
    out.hidden[i] = inner.hidden[k];
    out.bold[i] = inner.bold[k];
    out.italic[i] = inner.italic[k];
  });
  return out;
}

/** The words without the bold and italic marks, or the graphics placed in an answer (D-233). Bullets and numbers stay: they read fine as text. */
export function plainText(md: string): string {
  return withoutFigures(md)
    .split("\n")
    .flatMap((line) => unmarkedLines(headingOf(line)?.text ?? line))
    .map((line) => parseInline(line).map((s) => s.text).join(""))
    .join("\n");
}

/** The words the checks read: no marks and no list bullets or numbers, so "1." isn't read as a figure. */
export function proseText(md: string): string {
  return plainText(md).replace(/^( *)(?:[•-]|\d{1,3}[.)])[ \t]+/gm, "$1");
}

/**
 * A search snippet, flattened to one line. FTS cuts the body anywhere, so a snippet can hold one
 * half of a bold or italic pair, or of a word style's mark; those go too, but a star between spaces or inside
 * a word ("5 * 3", "rate*s") stays.
 */
/**
 * D-653: a search snippet with no word style mark, whole or cut at a " … " or either end
 * ("blue]]SOC 2", "[[run:light"), also with the found word marked inside it (char 2 and char 3).
 */
const MARK_INSIDE = "[a-z0-9:/\\-\\u0002\\u0003]";
const WHOLE_RUN = new RegExp(`\\[\\[${MARK_INSIDE}{0,70}\\]\\]`, "g");
const CUT_START = new RegExp(`(^|\\s…\\s)${MARK_INSIDE}*\\]\\]`, "g");
const CUT_END = new RegExp(`\\[\\[${MARK_INSIDE}*(?=$|\\s…\\s)`, "g");
const CUT_BOTH = new RegExp(`(^|\\s…\\s)[\\u0002\\u0003]*(?:\\/[\\u0002\\u0003]*run|run[\\u0002\\u0003]*:)${MARK_INSIDE}*(?=$|\\s…\\s)`, "g");
function withoutCutRuns(snippet: string): string {
  return snippet
    .replace(WHOLE_RUN, (m) => (/^\[\[[\u0002\u0003]*(?:\/[\u0002\u0003]*)?run/.test(m) ? "" : m))
    .replace(CUT_START, "$1")
    .replace(CUT_END, "")
    .replace(CUT_BOTH, "$1");
}

export function snippetText(snippet: string): string {
  return proseText(withoutCutRuns(snippet))
    .replace(/\*{2,3}/g, "")
    .replace(/(?<![\p{L}\p{N}])\*(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}.,;:!?)])\*(?![\p{L}\p{N}])/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export const hasFormatting = (md: string) => new RegExp(EMPHASIS.source, "u").test(md) || parseInline(md).some((s) => s.run) || md.split("\n").some((l) => LIST_LINE.test(l) || !!headingOf(l) || STYLE_LINE.test(l) || isRowLine(l));

/**
 * Blocks for rendering: each line is its own paragraph (D-280); list lines become (nested) lists; a
 * figure line is a figure; a table (D-278, `tableAt`), the library's own "a | b" rows included, is
 * taken first.
 */
export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let stack: ListBlock[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", text: para.join("\n") });
    para = [];
  };
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const table = tableAt(lines, i);
    if (table) {
      flush();
      stack = [];
      blocks.push(table.block);
      i = table.end - 1;
      continue;
    }
    const m = LIST_LINE.exec(line);
    const figure = line.includes("[[figure:") ? figureOf(line) : null;
    if (figure) {
      flush();
      stack = [];
      blocks.push({ type: "figure", id: figure });
      continue;
    }
    const marked = paragraphStyleOf(line);
    if (marked && !marked.style) {
      // D-653: a style that is not offered reads as Body text.
      stack = [];
      flush();
      para.push(marked.text);
      continue;
    }
    const heading = headingOf(line) ?? styledOf(line);
    if (heading) {
      flush();
      stack = [];
      blocks.push(heading);
      continue;
    }
    if (!line.trim()) {
      flush();
      stack = [];
      continue;
    }
    if (!m) {
      stack = [];
      flush();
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


/** The subset of a ProseMirror (Tiptap) JSON document the editor produces. */
export interface PMNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: PMNode[];
}

/** Splits text that holds atoms (citation markers) the editor shows as pills. */
export type AtomSplit = (text: string) => Array<string | { raw: string; label: string }>;

function inlineNodes(text: string, atoms?: AtomSplit): PMNode[] {
  const out: PMNode[] = [];
  text.split("\n").forEach((line, i) => {
    if (i > 0) out.push({ type: "hardBreak" });
    for (const s of parseInline(line)) {
      const marks = [...(s.bold ? [{ type: "bold" }] : []), ...(s.italic ? [{ type: "italic" }] : []), ...(s.run ? [{ type: "characterStyle", attrs: { id: s.run } }] : [])];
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

/**
 * The stored text as the editor's document. With `figures`, a graphic in an answer is a block that
 * moves but can't be typed into; without it (library text), the line stays words.
 */
function tableNode(t: TableBlock, atoms?: AtomSplit): PMNode {
  return {
    type: "table",
    content: rowSlots(t).map((slots, i) => ({
      type: "tableRow",
      content: slots.flatMap((s) =>
        s.kind === "cell"
          ? [{ type: t.header && i === 0 ? "tableHeader" : "tableCell", attrs: { colspan: s.across, rowspan: s.down }, content: [{ type: "paragraph", content: inlineNodes(s.text, atoms) }] }]
          : [],
      ),
    })),
  };
}

export function mdToDoc(md: string, atoms?: AtomSplit, figures = false): PMNode {
  const blocks = parseBlocks(md);
  const content = blocks.map((b): PMNode => {
    if (b.type === "p") return { type: "paragraph", content: inlineNodes(b.text, atoms) };
    if (b.type === "heading") return { type: "heading", attrs: { level: b.level }, content: inlineNodes(b.text, atoms) };
    if (b.type === "styled") return { type: "styled", attrs: { style: b.style }, content: inlineNodes(b.text, atoms) };
    if (b.type === "table") return tableNode(b, atoms);
    if (b.type === "figure") return figures ? { type: "figure", attrs: { id: b.id } } : { type: "paragraph", content: [{ type: "text", text: figureLine(b.id) }] };
    return listNode(b, atoms);
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

const WRAP = (s: Span) => (s.bold && s.italic ? "***" : s.bold ? "**" : s.italic ? "*" : "");

/**
 * Spans back to marks. Spaces at a span's edges move outside its marks, so the marks parse again.
 * D-653: bold and italic are stored exactly as with no word style; each word style's marks then go
 * around its words, inside one line, so taking them out gives back that same text.
 */
export function spansToMd(spans: Span[]): string {
  const merged: Span[] = [];
  for (const s of spans) {
    const prev = merged.at(-1);
    if (prev && !!prev.bold === !!s.bold && !!prev.italic === !!s.italic) prev.text += s.text;
    else if (s.text) merged.push({ ...s });
  }
  // Where each word that shows lands in the stored text.
  let md = "";
  const place: number[] = [];
  for (const s of merged) {
    const w = WRAP(s);
    s.text.split("\n").forEach((line, i) => {
      if (i > 0) {
        place.push(md.length);
        md += "\n";
      }
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(line)!;
      const wrap = w && m[2] ? w : "";
      for (const [part, before, after] of [[m[1], "", ""], [m[2], wrap, wrap], [m[3], "", ""]] as const) {
        md += before;
        for (let k = 0; k < part.length; k++) {
          place.push(md.length);
          md += part[k];
        }
        md += after;
      }
    });
  }
  const words = spans.map((s) => s.text).join("");
  const runs: Array<{ from: number; to: number; run: string }> = [];
  let pos = 0;
  for (const s of spans) {
    if (s.run && s.text) {
      const prev = runs.at(-1);
      if (prev && prev.run === s.run && prev.to === pos) prev.to += s.text.length;
      else runs.push({ from: pos, to: pos + s.text.length, run: s.run });
    }
    pos += s.text.length;
  }
  const marks: Array<{ at: number; mark: string }> = [];
  for (const r of runs) {
    let from = r.from;
    for (const piece of words.slice(r.from, r.to).split("\n")) {
      const lead = piece.length - piece.trimStart().length;
      const core = piece.trim();
      if (core) {
        const a = from + lead;
        const b = a + core.length - 1;
        marks.push({ at: place[a], mark: `[[run:${r.run}]]` }, { at: place[b] + 1, mark: "[[/run]]" });
      }
      from += piece.length + 1;
    }
  }
  for (const { at, mark } of marks.sort((x, y) => y.at - x.at)) md = md.slice(0, at) + mark + md.slice(at);
  return md;
}

function inlineToMd(nodes: PMNode[] = []): string {
  const spans: Span[] = [];
  for (const n of nodes) {
    if (n.type === "hardBreak") spans.push({ text: "\n" });
    else if (n.type === "citation") spans.push({ text: String(n.attrs?.raw ?? "") });
    else if (n.type === "text") {
      const has = (t: string) => !!n.marks?.some((m) => m.type === t);
      const run = characterStyle(String(n.marks?.find((m) => m.type === "characterStyle")?.attrs?.id ?? ""))?.id;
      spans.push({ text: n.text ?? "", bold: has("bold"), italic: has("italic"), ...(run ? { run } : {}) });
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

/** D-278: a styled paragraph as its stored line, on one line; an empty one, or one in a style no longer offered, is a plain paragraph. */
function styledLine(style: string, words: string): string {
  const one = words.replace(/\s*\n\s*/g, " ").trim();
  return one && isMarked(style) ? `${paragraphStyle(style).mark}${one}` : words;
}

/** D-276: a heading as its stored line, on one line; an empty one is an empty paragraph. */
function headingLine(level: number, words: string): string {
  const one = words.replace(/\s*\n\s*/g, " ").trim();
  return one ? `${headingStyle(headingLevel(level)).mark}${one}` : "";
}

/** A cell's words: its paragraphs (and any list lines pasted into it) one line each. */
function cellToMd(cell: PMNode): string {
  const lines: string[] = [];
  const walk = (n: PMNode) => (n.type === "paragraph" ? lines.push(inlineToMd(n.content)) : (n.content ?? []).forEach(walk));
  (cell.content ?? []).forEach(walk);
  return lines.join("\n");
}

/** D-425: what a Save beside an editor says while a heading in it is marked; the line under the heading says what to change. */
export const FIX_MARKED_HEADING = "Fix the marked heading first.";

/**
 * D-425: the first heading in an editor's document that would be stored as a line the reader takes
 * for words, as the one plain line that says what to change; null when every heading reads back.
 * The editor marks the line, and every Save that takes the editor's words refuses while this is set.
 */
export function headingProblem(doc: PMNode): string | null {
  for (const b of doc.content ?? []) {
    if (b.type !== "heading") continue;
    const line = headingLine(Number(b.attrs?.level), inlineToMd(b.content));
    if (line && !headingOf(line)) return unreadableHeading(line.replace(/^#+\s*/, "")) ?? HEADING_TOO_LONG;
  }
  return null;
}

/** D-463: how many merged cells the editor's document holds. */
function mergedCount(n: PMNode): number {
  const own = (n.type === "tableCell" || n.type === "tableHeader") && (Number(n.attrs?.colspan ?? 1) > 1 || Number(n.attrs?.rowspan ?? 1) > 1) ? 1 : 0;
  return own + (n.content ?? []).reduce((sum, c) => sum + mergedCount(c), 0);
}

/** D-463: whether the stored text keeps every merged cell the editor shows (a header-to-body merge is split). */
export function keepsMerges(doc: PMNode, md: string): boolean {
  const shown = mergedCount(doc);
  return !shown || shown === parseBlocks(md).reduce((sum, b) => sum + (b.type === "table" ? b.merges.length : 0), 0);
}

/** D-463: a table in the editor as stored lines, a merged cell (made here or pasted) kept with marks. */
function tableToMd(table: PMNode): string {
  const rows = (table.content ?? []).map((r) => r.content ?? []);
  const header = !!rows[0]?.length && rows[0].every((c) => c.type === "tableHeader");
  const span = (n: unknown) => Math.max(1, Number(n ?? 1) || 1);
  const marked = placeCells(rows.map((r) => r.map((cell) => ({ text: cellToMd(cell), across: span(cell.attrs?.colspan), down: span(cell.attrs?.rowspan) }))));
  return tableMd({ header, ...readSpans(marked, header) });
}

/** The editor's document as stored text. Lists sit one newline from their neighbours, paragraphs a blank line. */
export function docToMd(doc: PMNode): string {
  let out = "";
  let prevList = false;
  let prevFigure = false;
  for (const b of doc.content ?? []) {
    const isList = b.type === "bulletList" || b.type === "orderedList";
    // D-278: a table stands apart as a figure does.
    const isFigure = b.type === "figure" || b.type === "table";
    const s = isList
      ? listToMd(b, 0)
      : b.type === "table"
        ? tableToMd(b)
        : isFigure
          ? figureLine(String(b.attrs?.id ?? ""))
          : b.type === "heading"
            ? headingLine(Number(b.attrs?.level), inlineToMd(b.content))
            : b.type === "styled"
              ? styledLine(String(b.attrs?.style ?? ""), inlineToMd(b.content))
              : inlineToMd(b.content);
    if (b.type === "figure" && !b.attrs?.id) continue;
    if (b.type === "table" && !s.replace(/[|\s-]/g, "")) continue;
    // A figure always stands a blank line from its neighbours.
    if (out) out += (isList || prevList) && !isFigure && !prevFigure ? "\n" : "\n\n";
    out += s;
    prevList = isList;
    prevFigure = isFigure;
  }
  return out.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
}
