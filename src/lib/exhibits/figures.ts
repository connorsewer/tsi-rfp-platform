/**
 * D-233. A graphic inside an answer: its own paragraph in the answer's text, `[[figure:<exhibit_id>]]`,
 * so it travels with the answer's versions, history and diffs. The figure points at the RFP's
 * exhibit, never at a version, so a new version shows everywhere at once. The checks, character
 * counts and limits read the words only (`withoutFigures`); the drafter never adds or drops one,
 * and a redraft keeps each figure after the same paragraph (`keepFigures`).
 *
 * Pure text, so the editor, the pages and the server share it.
 */

const LINE = /^\[\[figure:([0-9A-Za-z-]{1,64})\]\]$/;

/**
 * The text's blocks: paragraphs and lists, split on blank lines as `parseBlocks` splits them. A
 * figure line is always a block of its own, even when a single newline joins it to a list.
 */
const blocksOf = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)
    .flatMap((b) => {
      if (!b.includes("[[figure:")) return [b];
      const out: string[] = [];
      let words: string[] = [];
      for (const line of b.split("\n")) {
        if (!LINE.test(line.trim())) {
          words.push(line);
          continue;
        }
        if (words.length) out.push(words.join("\n"));
        out.push(line);
        words = [];
      }
      if (words.length) out.push(words.join("\n"));
      return out;
    })
    .map((b) => b.trim())
    .filter(Boolean);

const join = (blocks: string[]) => blocks.join("\n\n");

/**
 * D-424: a block that is only heading lines ("# Title"). It names the paragraph below it, so a
 * graphic is never placed between a heading and its words: placing counts paragraphs of words only.
 */
const isHeadingBlock = (block: string) => block.split("\n").every((line) => /^#{1,6}[ \t]+\S/.test(line.trim()));

/** The exhibit a block shows, when the block is a figure line. */
export function figureOf(block: string): string | null {
  return LINE.exec(block.trim())?.[1] ?? null;
}

export const figureLine = (exhibit_id: string) => `[[figure:${exhibit_id}]]`;

/** The exhibits an answer shows, in the order they stand. */
export function figureIds(text: string): string[] {
  return blocksOf(text)
    .map(figureOf)
    .filter((id): id is string => !!id);
}

export const hasFigures = (text: string) => text.includes("[[figure:") && figureIds(text).length > 0;

/** The answer's words without its figures: what the checks, counts and limits read. */
export function withoutFigures(text: string): string {
  if (!text.includes("[[figure:")) return text;
  return join(blocksOf(text).filter((b) => !figureOf(b)));
}

/** The paragraphs of words a figure can be placed after, in order. */
export function wordParagraphs(text: string): string[] {
  return blocksOf(text).filter((b) => !figureOf(b));
}

/**
 * Where each figure stands: how many paragraphs of words come before it. A redraft puts it back
 * after the same paragraph, or at the end when the new words have fewer.
 */
function placesOf(text: string, skipHeadings = false): Array<{ id: string; after: number }> {
  let words = 0;
  const out: Array<{ id: string; after: number }> = [];
  for (const b of blocksOf(text)) {
    const id = figureOf(b);
    if (id) out.push({ id, after: words });
    else if (!(skipHeadings && isHeadingBlock(b))) words++;
  }
  return out;
}

function place(words: string[], figures: Array<{ id: string; after: number }>, skipHeadings = false): string {
  const out: string[] = [];
  const counted = skipHeadings ? words.filter((w) => !isHeadingBlock(w)).length : words.length;
  const at = (n: number) => figures.filter((f) => Math.min(f.after, counted) === n).forEach((f) => out.push(figureLine(f.id)));
  at(0);
  let n = 0;
  words.forEach((w) => {
    out.push(w);
    if (skipHeadings && isHeadingBlock(w)) return;
    at(++n);
  });
  return join(out);
}

/**
 * New words with the figures the earlier text had, each after the same paragraph. Words that
 * already carry their figures (a person moved one) are left as they are.
 */
export function keepFigures(before: string, after: string): string {
  // D-424: counted in paragraphs of words, headings aside, so a graphic never lands between a heading and its words.
  const figures = placesOf(before, true);
  if (!figures.length || hasFigures(after)) return after;
  return place(wordParagraphs(after), figures, true);
}

/**
 * The text with a figure added after paragraph `after` of its words (1 for after the first;
 * 0 for before them all), or at the end when `after` is null. One figure per exhibit per answer.
 */
export function insertFigure(text: string, exhibit_id: string, after: number | null): string {
  const words = wordParagraphs(text);
  const figures = placesOf(text).filter((f) => f.id !== exhibit_id);
  const n = after === null ? words.length : Math.max(0, Math.min(after, words.length));
  return place(words, [...figures, { id: exhibit_id, after: n }]);
}

export function removeFigure(text: string, exhibit_id: string): string {
  return join(blocksOf(text).filter((b) => figureOf(b) !== exhibit_id));
}

/** The figure one block up or down: it trades places with the paragraph or figure beside it. */
export function moveFigure(text: string, exhibit_id: string, way: "up" | "down"): string {
  const blocks = blocksOf(text);
  const i = blocks.findIndex((b) => figureOf(b) === exhibit_id);
  const j = way === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= blocks.length) return text;
  [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
  return join(blocks);
}

/** How many paragraphs of words stand before the figure: where Undo puts it back. Null when it isn't there. */
export function figureAfter(text: string, exhibit_id: string): number | null {
  return placesOf(text).find((f) => f.id === exhibit_id)?.after ?? null;
}

/** Can the figure move that way: false at the top or the bottom of the answer. */
export function canMove(text: string, exhibit_id: string, way: "up" | "down"): boolean {
  const blocks = blocksOf(text);
  const i = blocks.findIndex((b) => figureOf(b) === exhibit_id);
  return i >= 0 && (way === "up" ? i > 0 : i < blocks.length - 1);
}

/** The answer as Ask reads it: each figure line as "[Graphic: name]". */
export function figuresAsWords(text: string, name: (exhibit_id: string) => string | undefined): string {
  if (!text.includes("[[figure:")) return text;
  return join(blocksOf(text).map((b) => {
    const id = figureOf(b);
    return id ? `[Graphic: ${name(id) ?? "a graphic no longer on this RFP"}]` : b;
  }));
}
