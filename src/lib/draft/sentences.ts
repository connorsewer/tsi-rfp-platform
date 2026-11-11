import { headingOf, proseText } from "@/lib/text/rich";

/**
 * Model-free pieces of the sentence check: split an answer into the sentences a
 * reviewer signs, find the passage of a source that best matches one, and say whether a sentence
 * is new text (found in no source). Pure, so the check and the page share one reading.
 */

/** Citation markers the drafter leaves in the text, e.g. "[3f80…-…]". */
const MARKER = /\[[0-9a-f]{8}-[0-9a-f-]{27}(?:\s*[;,]\s*[0-9a-f]{8}-[0-9a-f-]{27})*\]/g;

const ID = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`;
const PAREN_MARKER = new RegExp(String.raw`\((${ID}(?:\s*[;,]\s*${ID})*)\)`, "gi");

/**
 * Now and then the drafter cites in parentheses, "(3f80…)", which no reader turns into a
 * citation, so the raw id showed in the answer and in what a person copied. Ids in parentheses
 * become the bracket marker every reader knows.
 */
export function bracketMarkers(text: string): string {
  return text.replace(PAREN_MARKER, (_m, ids: string) => `[${ids.toLowerCase()}]`);
}

/** Words that carry no claim. */
const STOP = new Set(
  "a an and are as at be been by can for from has have in into is it its of on or our over such that the their them these this those to was we were which will with within who whom tsi tsi's".split(" "),
);

/** A sentence shorter than this carries no checkable claim (a heading, "Yes.", a lead-in). */
const MIN_WORDS = 5;

/** Sentences read per answer. Past this the rest are marked not checked rather than paid for. */
export const MAX_SENTENCES = 40;

export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9'%$.,-]*[a-z0-9%]|[a-z0-9]/g) ?? []).map((w) => w.replace(/[.,]+$/, "")).filter((w) => w.length > 1 && !STOP.has(w));
}

/** The sentences of an answer a reviewer is signing, without marks, bullets or citation markers. */
export function answerSentences(md: string): string[] {
  // D-424: a heading names a part of the answer; it states nothing a source must back.
  const words = md
    .split("\n")
    .filter((line) => !headingOf(line))
    .join("\n");
  return proseText(words)
    .replace(MARKER, "")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])|\n+/)
    .map((s) => s.replace(/\s{2,}/g, " ").trim())
    .filter((s) => s.length > 0 && !/:$/.test(s) && s.split(/\s+/).length >= MIN_WORDS);
}

export interface Passage {
  text: string;
  /** Character offset of the passage in the source text. */
  start: number;
  /** Share of the sentence's content words found in the passage, 0 to 1. */
  overlap: number;
}

/** Characters of source the judge reads per sentence: a few sentences of context. */
export const PASSAGE_CHARS = 900;

/**
 * The window of the source that shares the most content words with the sentence. Windows start at
 * sentence breaks, so the judge reads whole sentences, and run to PASSAGE_CHARS.
 */
export function bestPassage(sentence: string, source: string, size = PASSAGE_CHARS): Passage {
  const want = new Set(contentWords(sentence));
  if (want.size === 0 || !source.trim()) return { text: source.slice(0, size), start: 0, overlap: 0 };
  const starts = windowStarts(source);
  let best: Passage = { text: source.slice(0, size), start: 0, overlap: -1 };
  for (const start of starts) {
    const text = source.slice(start, start + size);
    const have = new Set(contentWords(text));
    let hit = 0;
    for (const w of want) if (have.has(w)) hit++;
    const overlap = hit / want.size;
    if (overlap > best.overlap) best = { text, start, overlap };
    if (overlap === 1) break;
  }
  return { ...best, overlap: Math.max(0, best.overlap) };
}

/** Where the windows of a source start: its beginning and every sentence break. */
function windowStarts(source: string): number[] {
  const starts = [0];
  for (const m of source.matchAll(/(?<=[.!?\n])\s+/g)) starts.push(m.index! + m[0].length);
  return starts;
}

/** A source cut into the windows `bestPassage` reads, each window's words read once. */
export interface PassageIndex {
  source: string;
  size: number;
  starts: number[];
  /** For each content word, the windows (by position in `starts`) that hold it, in order. */
  windowsWith: Map<string, number[]>;
}

/**
 * Reads a source's windows once, so many sentences can be matched against it. `bestPassage` reads
 * every window again for each sentence: matching every question of an RFP against a long addendum
 * that way took tens of seconds on every Files and Today render (live, 10 Nov 2026).
 */
export function passageIndex(source: string, size = PASSAGE_CHARS): PassageIndex {
  const starts = source.trim() ? windowStarts(source) : [0];
  const windowsWith = new Map<string, number[]>();
  starts.forEach((start, i) => {
    for (const w of new Set(contentWords(source.slice(start, start + size)))) {
      const at = windowsWith.get(w);
      if (at) at.push(i);
      else windowsWith.set(w, [i]);
    }
  });
  return { source, size, starts, windowsWith };
}

/** `bestPassage` against an index: the same window (the first with the most words), the same overlap. */
export function bestPassageIn(index: PassageIndex, sentence: string): Passage {
  const { source, size, starts } = index;
  const want = new Set(contentWords(sentence));
  if (want.size === 0 || !source.trim()) return { text: source.slice(0, size), start: 0, overlap: 0 };
  const hits = new Uint32Array(starts.length);
  for (const w of want) for (const i of index.windowsWith.get(w) ?? []) hits[i]++;
  let best = 0;
  for (let i = 1; i < hits.length; i++) if (hits[i] > hits[best]) best = i;
  const start = starts[best];
  return { text: source.slice(start, start + size), start, overlap: hits[best] / want.size };
}

/** Below this share of words found in any source, a sentence is new text a reviewer should read. */
const NEW_TEXT_OVERLAP = 0.4;

export const isNewText = (bestOverlap: number) => bestOverlap < NEW_TEXT_OVERLAP;

/**
 * Per cited source, the passage that backs the sentences
 * citing it: those sentences read together against the source, as the check reads them. Pure, so
 * Write shows it on the pill and the evidence panel highlights the same words.
 */
export function citedPassages(md: string, sources: ReadonlyMap<string, string>, size = 240): Map<string, string> {
  const out = new Map<string, string>();
  // A marker after the full stop belongs to the sentence before it.
  const pieces = proseText(md).split(/(?<=[.!?\]])\s+(?!\[)|\n+/);
  for (const [id, source] of sources) {
    const citing = pieces.filter((p) => p.toLowerCase().includes(id.toLowerCase())).map((p) => p.replace(MARKER, "").trim());
    if (!citing.length || !source.trim()) continue;
    const passage = bestPassage(citing.join(" "), source, size);
    if (passage.overlap > 0) out.set(id, passage.text.trim());
  }
  return out;
}
