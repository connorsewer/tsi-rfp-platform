/**
 * D-423. A best guess's blank: "[To confirm: How many inbound calls a week?]". One short question
 * an expert answers; on the page it shows as a blank, in Word it reads as written, and Final check
 * names every one left (it stops the bid until a person fills or removes it).
 */

/** How a blank reads in the answer and in Word. */
export const blankText = (question: string) => `[To confirm: ${question.trim().replace(/[\]\n]+/g, " ").replace(/\s+/g, " ")}]`;

/** A blank in an answer. */
export const BLANK = /\[To confirm:[^\]\n]*\]/gi;

export function blanksOf(text: string): string[] {
  return [...new Set(text.match(BLANK) ?? [])];
}

/** The question a blank asks. */
export const blankQuestion = (blank: string) => blank.replace(/^\[To confirm:\s*/i, "").replace(/\]$/, "").trim();
