/**
 * How an answer approved or sent on an RFP reads as a new Library entry: its title from the question, its words
 * from the answer, without what belongs to the buyer's form. Used by the Library taking an approved answer (D-226)
 * and by Add in From RFPs, so both make the same entry. Pure, so the Inbox's title field starts from the same title.
 */

/** A spreadsheet cell that says nothing about the question: a formula, a bare number, "N/A", or a mark like "[Vendor to complete]". */
const emptyCell = (cell: string) =>
  /^=/.test(cell) || /^\d+(?:\.\d+)*\.?$/.test(cell) || /^(?:n\/?a|none|tbd|-+|—|_{3,})$/i.test(cell) || /^(?:\[[^\]]*\]|<[^>]*>)$/.test(cell);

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

/** The answer as an entry's words: a box the buyer's form marked before the answer ("☒ TSI supports…") comes off. */
export const entryBody = (answer: string) => answer.replace(/^(\s*(?:<p>)?)\s*(?:[☐☑☒□■▢❑❒]|\[[ xX✓]?\])\s*/, "$1");
