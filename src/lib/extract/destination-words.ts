import { ANSWER_DESTINATION, type AnswerDestination } from "@/lib/domain/enums";

/** D-243: what a row can show: the five places a person picks from, and a File upload question's file. */
export type Shown = AnswerDestination | "upload";

export const DESTINATION_WORDS: Record<Shown, string> = {
  word: "Our Word response",
  spreadsheet: "The buyer's spreadsheet",
  spreadsheet_via_word: "Word, then the buyer's spreadsheet",
  buyer_form: "The buyer's form",
  portal: "The buyer's portal",
  upload: "A file we upload",
};

/** The table's short form; the full words are its title. */
export const DESTINATION_SHORT: Record<Shown, string> = {
  word: "Word",
  spreadsheet: "Spreadsheet",
  spreadsheet_via_word: "Word, then sheet",
  buyer_form: "Buyer's form",
  portal: "Portal",
  upload: "File upload",
};

export const isDestination = (v: unknown): v is AnswerDestination => (ANSWER_DESTINATION as readonly unknown[]).includes(v);
