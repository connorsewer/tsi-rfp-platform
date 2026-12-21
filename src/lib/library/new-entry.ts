/**
 * How an answer approved or sent on an RFP reads as a new Library entry: its title from the question, its words
 * from the answer, without what belongs to the buyer's form. Used by the Library taking an approved answer (D-226)
 * and by Add in From RFPs, so both make the same entry. Pure, so the Inbox's title field starts from the same title.
 */

/** A spreadsheet cell that says nothing about the question: a formula, a number ("12", "Q12"), "N/A", the answer type ("Yes/No"), or a mark like "[Vendor to complete]". */
const emptyCell = (cell: string) =>
  /^=/.test(cell) ||
  /^(?:q(?:uestion)?\s*)?\d+(?:\.\d+)*\.?$/i.test(cell) ||
  /^(?:n\/?a|none|tbd|-+|—|_{3,}|yes\s*\/\s*no|y\s*\/\s*n)$/i.test(cell) ||
  /^(?:\[[^\]]*\]|<[^>]*>)$/.test(cell);

/**
 * The question as an entry's title. A spreadsheet row reads as its cells joined by tabs ("=B18+1", the question,
 * "N/A"): only the cells with the buyer's words stay. The RFP's own numbering comes off ("3.2.1 Describe…" reads
 * "Describe…").
 */
export function entryTitle(question: string): string {
  const cells = question.split("\t").map((c) => c.replace(/\s+/g, " ").trim());
  const words = cells.filter((c) => c && !emptyCell(c)).join(" ") || question.trim();
  return words.replace(/^\s*(?:\d+(?:\.\d+)+\.?|\(?\d+[.)]|\(?[A-Za-z][.)])\s+(?=\S)/, "").trim() || words;
}

/** Every box mark a form draws, checked or not. */
const ANY_BOX = /[☐☑☒□■▢❑❒]|\[[ xX✓]?\]/g;
/** A checked box at the start of the answer, after an opening paragraph tag. */
const LEADING_CHECKED = /^(\s*(?:<p>)?)\s*(?:[☒☑■]|\[[xX✓]\])\s*/;

/**
 * The answer as an entry's words: a checked box the buyer's form drew before the answer ("☒ TSI supports…") comes off,
 * but only when it is the answer's one box. With more boxes ("☐ Yes ☒ No") or an unchecked one, which box is marked
 * is the answer, so the words stay as they are.
 */
export function entryBody(answer: string): string {
  if ((answer.match(ANY_BOX) ?? []).length !== 1) return answer;
  return answer.replace(LEADING_CHECKED, "$1");
}
