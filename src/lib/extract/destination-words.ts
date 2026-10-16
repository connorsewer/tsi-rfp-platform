import { ANSWER_DESTINATION, type AnswerDestination } from "@/lib/domain/enums";

/** D-243: what a row can show: the five places a person picks from, and a File upload question's file. */
export type Shown = AnswerDestination | "upload";

/** The words the page, its dock and Ask all use for a place. */
export const DESTINATION_WORDS: Record<Shown, string> = {
  word: "Our Word response",
  spreadsheet: "Buyer's spreadsheet",
  spreadsheet_via_word: "Word, then buyer's spreadsheet",
  buyer_form: "Buyer's form",
  portal: "Buyer's portal",
  upload: "A file we upload",
};

/** The same place inside a sentence: "our Word response", "the buyer's spreadsheet". */
export function placeInSentence(d: Shown): string {
  if (d === "word") return "our Word response";
  if (d === "upload") return "a file we upload";
  if (d === "spreadsheet_via_word") return "Word, then the buyer's spreadsheet";
  return `the ${DESTINATION_WORDS[d].replace(/^./, (c) => c.toLowerCase())}`;
}

export const isDestination = (v: unknown): v is AnswerDestination => (ANSWER_DESTINATION as readonly unknown[]).includes(v);
