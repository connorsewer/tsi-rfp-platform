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

/** The Show filter's counts, from the same marks. */
export function markCounts(marks: ReadonlyMap<string, AnswerMark>): { all: number; best_guess: number; to_confirm: number; not_approved: number; not_drafted: number } {
  let not_drafted = 0;
  let best_guess = 0;
  let to_confirm = 0;
  let not_approved = 0;
  for (const m of marks.values()) {
    if (m === "not_drafted") not_drafted++;
    if (m === "best_guess") best_guess++;
    if (m === "to_confirm") to_confirm++;
    if (m !== "approved") not_approved++;
  }
  return { all: marks.size, best_guess, to_confirm, not_approved, not_drafted };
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

/** The Show filter: which marks each option keeps. */
export type ShowFilter = "all" | "best_guess" | "to_confirm" | "not_approved" | "mine";
export function shows(filter: ShowFilter, mark: AnswerMark | undefined, mine: boolean): boolean {
  if (filter === "all") return true;
  if (filter === "mine") return mine;
  if (filter === "not_approved") return mark !== "approved";
  return mark === filter;
}
