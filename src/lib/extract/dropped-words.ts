/**
 * D-524 PR 2: the words for what is on the rows Remove from the list removes. One place, so the dialog, Ask's
 * preview and the result say the same thing. Pure: the client dialog imports it.
 */

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What is at stake on the rows, as the sentence a person reads before pressing, or null when nothing is. */
export function atStake(rows: ReadonlyArray<{ approved: boolean; questions: number }>): string | null {
  const approved = rows.filter((r) => r.approved).length;
  const questions = rows.reduce((n, r) => n + r.questions, 0);
  const parts = [approved ? count(approved, "approved answer") : null, questions ? count(questions, "open expert question") : null].filter((p): p is string => !!p);
  if (!parts.length) return null;
  return `${parts.join(" and ")} ${parts.length === 1 && approved + questions === 1 ? "is" : "are"} on ${rows.length === 1 ? "this row" : "these rows"}.`;
}

/** The trust line: what the experts who were asked see. Withdrawing sends nothing; the question leaves their list. */
export function whoIsTold(rows: ReadonlyArray<{ questions: number }>): string | null {
  if (!rows.some((r) => r.questions)) return null;
  return "Nobody gets a message. The open expert questions leave the experts' lists, and Undo puts them back.";
}

/** D-545: the rows with a gate, in one line, or null when none has one. Removing them records each gate as Not a gate, as Remove does. */
export function heldByGate(rows: ReadonlyArray<{ label: string; gate: boolean }>): string | null {
  const held = rows.filter((r) => r.gate);
  if (!held.length) return null;
  const names = held.length <= 3 ? held.map((r) => r.label).join(", ") : `${held.length} questions`;
  return `${names} ${held.length === 1 ? "has a gate. It is" : "have gates. They are"} recorded as Not a gate, and Undo puts ${held.length === 1 ? "it" : "them"} back.`;
}
