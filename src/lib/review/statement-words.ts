import type { EXPERT_STATEMENT_ANSWER } from "@/lib/domain/enums";

/**
 * D-338. The words for statements an expert checks, with no database import, so the expert's sheet
 * and the writer's list (client code) say them the same way the server records them.
 */

export type StatementAnswer = (typeof EXPERT_STATEMENT_ANSWER)[number];

export const STATEMENT_LIMIT = 6;

export interface ShownStatement {
  id: string;
  position: number;
  text: string;
  /** The draft's words it came from. Writers only; never sent to the expert's page. */
  source: string | null;
  /** The writer who changed Signet's words, or wrote it; null when it is Signet's as made. */
  changed_by: string | null;
  answer: { answer: StatementAnswer; correction: string | null; at: string } | null;
}

/** What an expert's page gets: no source words, no writer names. */
export interface ExpertStatement {
  id: string;
  position: number;
  text: string;
  answer: { answer: StatementAnswer; correction: string | null } | null;
}

export interface StatementChoice {
  statement_id: string;
  /** The words the expert saw, so a choice never lands on words a writer changed since. */
  text: string;
  answer: StatementAnswer;
  correction?: string | null;
}

export const STATEMENT_LABEL: Record<StatementAnswer, string> = { yes: "Yes", no: "No", change: "Changed" };

const nameList = (parts: readonly string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/** "Sent. You said Yes to 2, No to 1 and changed 1." Parts that are zero are left out. */
export function sentLine(answers: ReadonlyArray<{ answer: StatementAnswer }>): string {
  const n = (a: StatementAnswer) => answers.filter((x) => x.answer === a).length;
  const said = [n("yes") && `Yes to ${n("yes")}`, n("no") && `No to ${n("no")}`].filter(Boolean) as string[];
  const changed = n("change") ? `changed ${n("change")}` : null;
  if (!said.length && !changed) return "Sent.";
  if (!said.length) return `Sent. You ${changed}.`;
  return `Sent. You said ${nameList(changed ? [...said, changed] : said)}.`;
}

/**
 * What an expert's choices add to their recorded answer, so the answer still says them if the
 * statements are ever gone. Recomputed from the rows to show the expert's own words without it.
 */
export function statementLines(rows: ReadonlyArray<{ text: string; answer: { answer: StatementAnswer; correction: string | null } | null }>): string {
  if (!rows.length) return "";
  const line = (r: (typeof rows)[number]) =>
    !r.answer ? `Not checked: ${r.text}` : r.answer.answer === "change" ? `Changed: "${r.text}" to "${r.answer.correction ?? ""}"` : `${STATEMENT_LABEL[r.answer.answer]}: ${r.text}`;
  return ["Statements checked:", ...rows.map(line)].join("\n");
}

/** The expert's own words in a recorded answer: the answer without the lines its statements added. */
export function ownStatementWords(answer_text: string, rows: Parameters<typeof statementLines>[0]): string {
  const lines = statementLines(rows);
  if (!lines || !answer_text.endsWith(lines)) return answer_text;
  return answer_text.slice(0, answer_text.length - lines.length).trim();
}

/** Why an expert's send is refused, naming the statement by its number; null when it may go. */
export function missingChoice(statements: ReadonlyArray<{ id: string; position: number }>, choices: ReadonlyArray<Omit<StatementChoice, "text">>, words: string): string | null {
  const by = new Map(choices.map((c) => [c.statement_id, c]));
  const ordered = [...statements].sort((a, b) => a.position - b.position);
  for (const [i, s] of ordered.entries()) {
    const c = by.get(s.id);
    if (c?.answer === "change" && !c.correction?.trim()) return `Write what is right for statement ${i + 1} first.`;
  }
  // Words alone may go (D-338, Design MUST 4); the writer sees which statements were not checked.
  if (words.trim()) return null;
  const open = ordered.findIndex((s) => !by.has(s.id));
  return open < 0 ? null : `Choose Yes, No or Change on statement ${open + 1} first.`;
}
