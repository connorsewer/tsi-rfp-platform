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

type Placed = { value: Shown; from: string } | null | undefined;

/** D-332 E-21: whether a row says its place. Rows that go to the page's usual place draw nothing; the norm line says it once. */
export function placeShows<G extends Placed>(goes: G, usual: Shown = "word"): goes is NonNullable<G> {
  // A File upload question says so in its answer type.
  return !!goes && goes.from !== "file" && goes.value !== usual;
}

/** The place most question rows go: our Word response unless more of them go to one other place. */
export function usualPlace(rows: ReadonlyArray<{ kind: string; goes: Placed }>): Shown {
  const n = new Map<Shown, number>();
  for (const r of rows) if (r.kind !== "heading" && r.goes && r.goes.from !== "file") n.set(r.goes.value, (n.get(r.goes.value) ?? 0) + 1);
  let best: Shown = "word";
  for (const [v, c] of n) if (c > (n.get(best) ?? 0)) best = v;
  return best;
}

/**
 * D-426: what the Word files for the buyer print in place of the answer to a question a person sent to the
 * buyer's form. A pointer, not a claim that the form is done or attached: a person checks that on Final check.
 */
export const FORM_LINE = "See the buyer's form.";
