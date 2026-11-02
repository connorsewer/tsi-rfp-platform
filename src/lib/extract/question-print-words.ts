/** D-342: the words the Requirements sheet, Draft and Ask use for whether a question's words are in the response. Safe for the page to import. */
export const QUESTION_PRINT_WORDS = { on: "Question and answer", off: "Answer only" } as const;

/** The menu items that change it, on the sheet and in Draft's More. */
export const QUESTION_PRINT_ACTS = { on: "Include the question's words", off: "Do not include the question's words" } as const;

/** The quiet line under the question in Draft and Writing, and the tooltip on the list's "Answer only". */
export const ANSWER_ONLY_LINE = "Only the answer is included in the response.";

/** The sheet's note under the setting. */
export function questionPrintLine(p: { print: boolean; by: string | null; at: string | null; heading: string | null }, when: (at: string) => string): string {
  if (p.print) return "The question's words and its label are included above the answer.";
  const set = p.by ? `Set by ${p.by}${p.at ? `, ${when(p.at)}` : ""}. ` : "";
  return `${set}Only the answer is included${p.heading ? `, under “${p.heading}”` : ""}. The question's words stay here for the writers.`;
}
