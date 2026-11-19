import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { unsureGroups, type UnsureGroup } from "@/lib/extract/unsure-groups";
import { count, plural } from "@/lib/format/count";

/**
 * Upload-to-draft P2 (mockup board 10): the rows Signet is unsure of, as Start shows them. One card for each of Signet's
 * guesses, with one press that marks the whole group, and the rows Signet is less sure of listed first so a person looks at
 * them before pressing. Scanned words nobody checked have no guess: a person checks the words on Requirements.
 *
 * The groups are `unsureGroups` (the one grouping), so the cards add up to Start's unsure count. A press is a person's
 * act (requirement_set_kinds); nothing here writes. Pure read, no model call.
 */

/** Less-sure rows a card shows before "Show N more" (Design: 15 at most). */
export const LESS_SURE_SHOWN = 15;

export type UnsureGuess = Exclude<UnsureGroup["guess"], null>;

export interface UnsureRow {
  id: string;
  label: string | null;
  text: string;
}

export interface UnsureCard {
  /** The guess, or null for scanned words to check. */
  guess: UnsureGuess | null;
  title: string;
  line: string;
  /** The group press's words, or null where no kind press applies (scanned words). */
  press: string | null;
  rowIds: string[];
  lessSure: UnsureRow[];
  /** Less-sure rows past the first LESS_SURE_SHOWN. */
  lessSureMore: number;
}

export interface StartUnsure {
  /** Equals Start's unsure count: a row counts once for its kind and once more for unchecked scanned words. */
  total: number;
  /** Rows Signet has a guess for. */
  guessed: number;
  cards: UnsureCard[];
}

/** The kind's name for a count of rows, and what happens to it, in the team's words. */
const WORDS: Record<UnsureGuess, { one: string; many: string; line: string }> = {
  instruction: { one: "an instruction", many: "instructions", line: "Instructions stay in the buyer's files and on the check list. They get no answer." },
  boilerplate: { one: "standard text", many: "standard text", line: "Standard text stays in the buyer's files. It gets no answer." },
  heading: { one: "a heading", many: "headings", line: "Headings stay in the buyer's files and order the list. They get no answer." },
  question: { one: "a question", many: "questions", line: "Signet drafts an answer for each one you mark." },
};

/** "Signet thinks these 141 are instructions, not questions." */
export function cardTitle(guess: UnsureGuess, n: number): string {
  const w = WORDS[guess];
  const what = n === 1 ? `this row is ${w.one}` : `these ${n} are ${w.many}`;
  return `Signet thinks ${what}${guess === "question" ? "" : ", not questions"}`;
}

/** "Mark 141 as instructions (the 9 below included)": the button says what it does to the rows shown first (Design MUST 2). */
export function pressWords(guess: UnsureGuess, n: number, lessSure: number): string {
  const w = WORDS[guess];
  const head = n === 1 ? `Mark it as ${w.one}` : `Mark ${n} as ${w.many}`;
  // When every row is listed below, the count already says so.
  if (!lessSure || lessSure >= n || guess === "question") return head;
  return `${head} (the ${lessSure} below included)`;
}

export function startUnsure(db: Db, rfp_id: string): StartUnsure {
  const groups = unsureGroups(db, rfp_id);
  // One card per guess: the reads can differ, or the words name a duty, and both can guess the same kind.
  const byGuess = new Map<UnsureGuess | null, { rowIds: string[]; lessSureIds: string[] }>();
  for (const g of groups) {
    const at = byGuess.get(g.guess) ?? { rowIds: [], lessSureIds: [] };
    at.rowIds.push(...g.rowIds);
    at.lessSureIds.push(...g.lessSureIds);
    byGuess.set(g.guess, at);
  }
  const shownIds = [...byGuess.values()].flatMap((g) => g.lessSureIds.slice(0, LESS_SURE_SHOWN));
  const rows = new Map(
    (shownIds.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label, text: requirements.requirement_text }).from(requirements).where(inArray(requirements.requirement_id, shownIds)).all() : []).map((r) => [r.id, r] as const),
  );
  const cards: UnsureCard[] = [...byGuess.entries()]
    .map(([guess, g]): UnsureCard => {
      const lessSure = g.lessSureIds.slice(0, LESS_SURE_SHOWN).flatMap((id) => (rows.has(id) ? [rows.get(id)!] : []));
      if (guess === null) {
        return {
          guess,
          title: `Check the words of ${count(g.rowIds.length, "scanned row")}`,
          line: `Scanned text can have wrong words. A person reads ${plural(g.rowIds.length, "this row", "these rows")} against the page, then Signet can tell what ${plural(g.rowIds.length, "it is", "they are")}.`,
          press: null,
          rowIds: g.rowIds,
          lessSure: [],
          lessSureMore: 0,
        };
      }
      return { guess, title: cardTitle(guess, g.rowIds.length), line: WORDS[guess].line, press: pressWords(guess, g.rowIds.length, lessSure.length), rowIds: g.rowIds, lessSure, lessSureMore: g.lessSureIds.length - lessSure.length };
    })
    // Guessed groups by size, then the scanned words a person checks one at a time.
    .sort((a, b) => (a.guess === null ? 1 : 0) - (b.guess === null ? 1 : 0) || b.rowIds.length - a.rowIds.length);
  const total = cards.reduce((s, c) => s + c.rowIds.length, 0);
  return { total, guessed: cards.filter((c) => c.guess !== null).reduce((s, c) => s + c.rowIds.length, 0), cards };
}
