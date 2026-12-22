import { printable } from "@/lib/text/printable";
import { showsTable, tableToFill } from "@/lib/draft/fill-table";
import { rfpBlocks, rowsAsWords } from "@/lib/text/rich";

/**
 * D-333. A Checkbox question's options, read from the boxes in its own words: "All ☐ None ☐ Some ☐"
 * (the word before each box) or "☐ Yes ☐ No" (the word after it). The person's choice is stored as
 * the option words (`requirements.options_chosen`), and wherever the question prints, its marked boxes
 * print marked. Words with no boxes, or boxes with no word beside each, have no options: the writer
 * answers them in words.
 */

const BOX = /[☐☑☒□▢❑❒]|\[[ xX✓]?\]/g;
/** Where an option's words stop: a sentence or clause end, or a line break. */
const STOP = /[?:.;!\n]/;
const MAX_WORDS = 15;

/** A box prints in the buyer's own style: ☐ as ☒, [ ] as [X], □ as ■. */
function drawn(box: string, marked: boolean): string {
  if (box.startsWith("[")) return marked ? "[X]" : "[ ]";
  if (/[☐☑☒]/.test(box)) return marked ? "☒" : "☐";
  return marked ? "■" : box;
}

interface Box {
  at: number;
  end: number;
  box: string;
}

interface Read {
  text: string;
  boxes: Box[];
  options: string[];
}

function lastStop(words: string): number {
  for (let i = words.length - 1; i >= 0; i--) if (STOP.test(words[i])) return i;
  return -1;
}

function clean(words: string): string {
  return words.replace(/\s+/g, " ").trim().replace(/^[,\-–—/|]+\s*|\s*[,\-–—/|]+$/g, "").trim();
}

function fits(option: string): boolean {
  return option.length > 0 && option.split(" ").length <= MAX_WORDS && /\p{L}|\d/u.test(option);
}

function read(words: string): Read | null {
  // D-407: a buyer's table is read as its rows' words, so a box in a cell reads as one.
  words = rowsAsWords(words);
  // A Wingdings box at the very end would be dropped as a stray mark, so it is drawn first.
  const text = printable(words.replace(/\uf0a8/g, "\u2610"));
  const boxes = [...text.matchAll(BOX)].map((m) => ({ at: m.index, end: m.index + m[0].length, box: m[0] }));
  if (!boxes.length) return null;
  const before = text.slice(0, boxes[0].at).replace(/\s+$/, "");
  const after = text.slice(boxes.at(-1)!.end).replace(/^\s+/, "");
  const lastWords = clean(after.slice(0, after.search(STOP) < 0 ? after.length : after.search(STOP)));
  const between = boxes.slice(1).map((b, i) => clean(text.slice(boxes[i].end, b.at)).split(" ").length);
  const most = between.length ? Math.max(...between) : 3;
  // Each box comes before its option ("Check one: ☐ Yes ☐ No") when only a clause end comes before the
  // first box, or when words come after the last box and they are as short as the options between boxes
  // ("Do you agree to Attachment B ☐ Yes ☐ No"). Otherwise each box comes after its option ("All ☐ None ☐").
  const boxFirst = before === "" || STOP.test(before.slice(-1)) || before.endsWith(")") || (/^\p{L}|^\d/u.test(after) && fits(lastWords) && lastWords.split(" ").length <= most);
  const options: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    let words: string;
    if (boxFirst) {
      const next = i + 1 < boxes.length ? boxes[i + 1].at : text.length;
      words = text.slice(boxes[i].end, next);
      const stop = words.search(STOP);
      if (stop >= 0) words = words.slice(0, stop);
    } else {
      const from = i === 0 ? 0 : boxes[i - 1].end;
      words = text.slice(from, boxes[i].at);
      if (i === 0) words = words.slice(lastStop(words) + 1);
    }
    options.push(clean(words));
  }
  // The end option is as long as the longest of the rest, not a run-in sentence: "Do you comply Yes ☐ No ☐",
  // "☐ Yes ☐ No If no, please explain below".
  if (options.length > 1) {
    const end = boxFirst ? options.length - 1 : 0;
    const rest = options.filter((_, i) => i !== end).map((o) => o.split(" ").length);
    const longest = Math.max(...rest);
    const words = options[end].split(" ");
    if (words.length > longest * 2) options[end] = (boxFirst ? words.slice(0, longest) : words.slice(-longest)).join(" ");
  }
  if (!options.every(fits)) return null;
  const seen = new Set(options.map((o) => o.toLowerCase()));
  return seen.size === options.length ? { text, boxes, options } : null;
}

/** The question's options in the order they print, or none when its words hold no readable boxes. */
export function checkboxOptions(words: string): string[] {
  return read(words)?.options ?? [];
}

/** The chosen options that are still in the words, in the words' order. */
export function chosenIn(words: string, chosen: readonly string[] | null | undefined): string[] {
  if (!chosen?.length) return [];
  const want = new Set(chosen.map((c) => c.toLowerCase()));
  return checkboxOptions(words).filter((o) => want.has(o.toLowerCase()));
}

/**
 * The question's words as they print: printable, and when a person chose, every box drawn ☐ or ☒.
 * With no choice the words print as the RFP gave them.
 */
export function withChoice(words: string, chosen: readonly string[] | null | undefined): string {
  const r = chosen?.length ? read(words) : null;
  if (!r) return printable(words);
  const want = new Set(chosen!.map((c) => c.toLowerCase()));
  let out = "";
  let from = 0;
  r.boxes.forEach((b, i) => {
    out += r.text.slice(from, b.at) + drawn(b.box, want.has(r.options[i].toLowerCase()));
    from = b.end;
  });
  return out + r.text.slice(from);
}

export interface Boxes {
  /** The options read from the question's boxes, in order. */
  options: string[];
  /** The ones TSI marks. */
  marked: string[];
  /** Marked options the question's words no longer have a box for. Kept until a person clears them. */
  gone: string[];
}

/** A Checkbox question's boxes and marks; null on any other Answer type. */
export function boxesOf(q: { requirement_text: string; response_type: string; options_chosen?: string[] | null }): Boxes | null {
  if (q.response_type !== "checkbox") return null;
  const options = checkboxOptions(q.requirement_text);
  const marked = chosenIn(q.requirement_text, q.options_chosen);
  const gone = (q.options_chosen ?? []).filter((c) => !marked.some((m) => m.toLowerCase() === c.toLowerCase()));
  return { options, marked, gone };
}

/**
 * A question's words as every page and file prints them: a Checkbox question's marked boxes marked, a
 * buyer's table as its rows' words (D-407: the answer sets the table out, filled in).
 */
export function questionWords(q: { requirement_text: string; response_type: string; options_chosen?: string[] | null }): string {
  const text = rowsAsWords(q.requirement_text);
  return q.response_type === "checkbox" ? withChoice(text, q.options_chosen) : printable(text);
}

/** D-651: a question's words above its answer. The answer shows the table to fill in, so its cells are not printed twice. */
export function questionAbove(q: Parameters<typeof questionWords>[0], answer: string): string {
  const table = q.response_type === "checkbox" ? null : tableToFill(q.requirement_text);
  const words = table && showsTable(table, answer) ? rfpBlocks(q.requirement_text).flatMap((b) => (b.type === "words" ? [b.text] : [])).join("\n") : "";
  return words ? printable(words) : questionWords(q);
}
