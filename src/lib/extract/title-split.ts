/**
 * D-427. A bold title the buyer wrote in front of a question, in the same paragraph ("Service
 * Availability: Is there a required timeframe…"), is a heading. The read writes it as its own heading
 * row above the question, both from the one passage, as a person's Split would. Pure: the read
 * (`requirements.ts`) and Join (`edit.ts`) decide with these.
 */

import type { PassageStyle } from "@/lib/ingest/passages/types";

/** Bold words that label a part of the question rather than name a section (D-427). */
const LABEL_WORDS = /^(note|important|example|option(\s+\S+)?|warning|tip|response|vendor response|required|mandatory|question\s*\S*)$/i;

/** The most words a title has. A longer bold run is a sentence, not a section's name. */
export const TITLE_MOST_WORDS = 8;

/** A title's words as a row shows them: the trailing colon goes (Design), the buyer's words stay. */
export const titleWords = (title: string) => title.trim().replace(/\s*:\s*$/, "").trim();

/** For comparing a title with a heading row already on the list: no trailing colon, no case. */
export const sameTitle = (text: string) => titleWords(text).replace(/\s+/g, " ").toLowerCase();

/**
 * The title a passage opens with, by how the file shows it: bold run-in words (`lead`), or else a short
 * title alone on its first line (`title_line`, Fix 2). A scanned page's lines are the engine's guess, so they are not used.
 */
export const runInTitle = (style: Pick<PassageStyle, "lead" | "title_line" | "ocr"> | null | undefined): string | undefined =>
  style?.lead ?? (style?.ocr ? undefined : style?.title_line);

/**
 * The heading's words and the question's words, when the passage's body (its words after its number)
 * opens with its bold title and the title passes every guard; null otherwise.
 */
export function titleSplit(lead: string | null | undefined, body: string): { title: string; rest: string } | null {
  const bold = lead?.trim();
  if (!bold) return null;
  const text = body.trim();
  if (!text.startsWith(bold)) return null;
  // A colon or dash the buyer wrote after the bold words belongs to the title, not the question.
  const rest = text.slice(bold.length).replace(/^\s*[:\-–—]\s*/, "").trim();
  const title = titleWords(bold);
  if (!title || !rest) return null;
  // The bold words are the sentence or the question itself.
  if (/[.?!]$/.test(title)) return null;
  if (title.split(/\s+/).length > TITLE_MOST_WORDS) return null;
  // Only a number or a letter ("3", "B)").
  if (/^(\p{N}+(\.\p{N}+)*|\p{L})[.)]?$/u.test(title)) return null;
  if (LABEL_WORDS.test(title)) return null;
  // A title in capitals ("CONFLICTS OF INTEREST:") runs into a numbered condition the buyer means as one item: Nikki's
  // FAU list keeps those whole, while her Corvallis and Oakland lists split the titles written in ordinary case.
  if (/\p{L}/u.test(title) && title === title.toUpperCase() && title.replace(/[^\p{L}]/gu, "").length > 3) return null;
  return { title, rest };
}

interface PairRow {
  kind: string;
  passage_ids: readonly string[];
}

/** A heading the read cut from the question right below it (or a person split off): one passage, so Join puts them back. */
export function isTitlePair(heading: PairRow, question: PairRow): boolean {
  if (heading.kind !== "heading" || question.kind === "heading") return false;
  if (!heading.passage_ids.length || heading.passage_ids.length !== question.passage_ids.length) return false;
  const mine = new Set(heading.passage_ids);
  return question.passage_ids.every((p) => mine.has(p));
}
