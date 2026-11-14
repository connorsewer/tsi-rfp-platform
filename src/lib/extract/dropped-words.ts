/**
 * D-524 PR 2: the words for what is on the rows Remove from the list takes off. One place, so the dialog, Ask's
 * preview and the result say the same thing. Pure: the client dialog imports it.
 */

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What is at stake on the rows, as the sentence a person reads before pressing, or null when nothing is. */
export function atStake(rows: ReadonlyArray<{ approved: boolean; questions: number; asks: number }>): string | null {
  const approved = rows.filter((r) => r.approved).length;
  const questions = rows.reduce((n, r) => n + r.questions, 0);
  const asks = rows.reduce((n, r) => n + r.asks, 0);
  const parts = [approved ? count(approved, "approved answer") : null, questions ? count(questions, "open expert question") : null, asks ? count(asks, "department ask") : null].filter((p): p is string => !!p);
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${list} ${parts.length === 1 && (approved + questions + asks === 1) ? "is" : "are"} on ${rows.length === 1 ? "this row" : "these rows"}.`;
}

/** The trust line: what the people who were asked see. Withdrawing sends nothing; the item leaves their list. */
export function whoIsTold(rows: ReadonlyArray<{ questions: number; asks: number }>): string | null {
  if (!rows.some((r) => r.questions || r.asks)) return null;
  return "Nobody gets a message. The open expert questions and department asks leave the lists of the people who were asked, and Undo puts them back.";
}
