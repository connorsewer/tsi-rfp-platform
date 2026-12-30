/** No imports: the Document page reads the same rules in the browser. */

/**
 * The Draft page's one mark per answer (Lite walk, Draft notes 3 to 6). One read per page, so the row, the Show
 * counts, the section counts and Approve N clean can never disagree: Library clean is shown exactly when the answer
 * is in `cleanAnswerIds`, the list Approve N clean approves.
 *
 * The order is fixed, the first that holds wins: an answer with a blank is To confirm whatever else it is (a blank
 * is never hidden inside a Library mark), then a question changed since (D-521), a change waiting for a person, a
 * best guess waiting, then Library to read (written, not clean: a person reads it on its own) and Library clean.
 * Approved and Not drafted sit outside that order.
 */
export type AnswerMark = "not_drafted" | "to_confirm" | "question_changed" | "proposed_change" | "best_guess" | "to_read" | "clean" | "approved";

/** What one answer's mark is chosen from. */
export interface MarkFacts {
  drafted: boolean;
  approved: boolean;
  blanks: boolean;
  question_changed: boolean;
  proposed_change: boolean;
  best_guess: boolean;
  clean: boolean;
}

/** The mark, from the facts, in the order above. */
export function answerMark(f: MarkFacts): AnswerMark {
  if (f.best_guess && !f.drafted) return "best_guess";
  if (!f.drafted) return "not_drafted";
  if (f.blanks) return "to_confirm";
  if (f.question_changed) return "question_changed";
  if (f.proposed_change) return "proposed_change";
  if (f.best_guess) return "best_guess";
  if (f.approved) return "approved";
  return f.clean ? "clean" : "to_read";
}

/** The words each mark shows on its row, and the row's one act. A mark says what to do next: a finished or clean answer shows none. */
export const MARK_WORDS: Record<AnswerMark, { mark: string | null; act: string | null }> = {
  not_drafted: { mark: null, act: null },
  to_confirm: { mark: "To confirm", act: "Fill the blank" },
  question_changed: { mark: "Question changed", act: "Read again" },
  // Design, 14 Nov: no accept act on words the row does not show. Until the old and new words are on the row, both open the answer to read.
  proposed_change: { mark: "Change waiting", act: "Read it" },
  best_guess: { mark: "Best guess", act: "Read it" },
  to_read: { mark: "Library", act: "Read it" },
  clean: { mark: null, act: null },
  approved: { mark: null, act: null },
};

/** D-658: the word an answer carries in Needs you, where each one says why it needs a person. */
export function needsWord(mark: AnswerMark | undefined, running: boolean): string | null {
  if (!mark) return null;
  if (mark === "not_drafted") return running ? "Signet is drafting" : "Not drafted";
  return mark === "to_read" ? "To read" : MARK_WORDS[mark].mark;
}

/** D-658: Draft's filter. A question with no mark yet needs a person too. Needs you, clean and approved add up to All. */
export type ShowFilter = "needs" | "all" | "approved" | "clean";
export const SHOW_FILTERS: readonly ShowFilter[] = ["needs", "all", "approved", "clean"];
export const needsYou = (mark: AnswerMark | undefined): boolean => mark !== "clean" && mark !== "approved";
/** What the Document opens on: what the address asks for; then the answer it names, which stays open whatever its mark becomes; then Needs you while an answer needs a person. A reader has nothing to settle, so their page opens on All. */
export function openingShow(p: { asked: string | undefined; needs: number; canWrite: boolean; answerOpened: boolean }): ShowFilter {
  const asked = SHOW_FILTERS.find((f) => f === p.asked);
  return asked ?? (p.answerOpened || (p.needs > 0 && p.canWrite) ? "needs" : "all");
}
export function shows(filter: ShowFilter, mark: AnswerMark | undefined): boolean {
  if (filter === "all") return true;
  if (filter === "needs") return needsYou(mark);
  return mark === filter;
}

/** The filter's three numbers and the clean count, from the marks, with approvals held for Undo read as approved (D-100). */
export function filterCounts(marks: ReadonlyMap<string, AnswerMark>, held: ReadonlySet<string> = new Set()): { needs: number; all: number; approved: number; clean: number } {
  let needs = 0;
  let approved = 0;
  let clean = 0;
  for (const [id, m] of marks) {
    const mark = held.has(id) ? "approved" : m;
    if (mark === "approved") approved++;
    else if (mark === "clean") clean++;
    else needs++;
  }
  return { needs, all: marks.size, approved, clean };
}

/** The buyer's reading order, the person's own sections first when asked, and the rows a live Draft all is about to write last. */
export function needsOrder(
  answers: ReadonlyArray<{ requirement_id: string; mine: boolean }>,
  marks: ReadonlyMap<string, AnswerMark>,
  opts: { mineFirst?: boolean; running?: boolean; held?: ReadonlySet<string> } = {},
): string[] {
  const open = answers.filter((a) => needsYou(marks.get(a.requirement_id)) && !opts.held?.has(a.requirement_id));
  const rank = (a: { requirement_id: string; mine: boolean }) => (opts.running && marks.get(a.requirement_id) === "not_drafted" ? 2 : 0) + (opts.mineFirst && !a.mine ? 1 : 0);
  return open
    .map((a, i) => ({ a, i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map(({ a }) => a.requirement_id);
}

/** What opens after an answer is approved or skipped: the next one, or from the end the first, so none is left behind. Null when no other is open. */
export function nextOpen(order: readonly string[], id: string): string | null {
  return stepFrom(order, id, 1) ?? order.find((o) => o !== id) ?? null;
}

/** The answer J (by 1) or K (by -1) moves to from `id`, or null at the end. An id no longer in the list starts from the top. */
export function stepFrom(order: readonly string[], id: string | null, by: 1 | -1): string | null {
  const at = id ? order.indexOf(id) : -1;
  if (at < 0) return order[0] ?? null;
  return order[at + by] ?? null;
}
