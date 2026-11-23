import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { unsureGroups, type UnsureGroup } from "@/lib/extract/unsure-groups";
import { count, plural } from "@/lib/format/count";

/**
 * Upload-to-draft P2 (mockup board 10): the rows Signet is unsure of, as Start shows them. A few cards by Signet's guess,
 * each with one press that marks the whole group, and the rows Signet is less sure of listed first so a person looks at
 * them before pressing. Scanned words nobody checked have no guess: a person checks the words on Requirements.
 *
 * The groups are `unsureGroups` (the one grouping), so the cards add up to Start's unsure count. A press is a person's
 * act (requirement_set_kinds_each); nothing here writes. Pure read, no model call.
 */

/** Less-sure rows a card shows before "Show N more" (Design: 15 at most). */
export const LESS_SURE_SHOWN = 15;

export type UnsureGuess = Exclude<UnsureGroup["guess"], null>;

export interface UnsureRow {
  id: string;
  label: string | null;
  text: string;
}

/**
 * Which card a row sits on. The reads' split rows that Signet guesses are not questions (instruction or boilerplate) share
 * one card: to a writer the choice is "question or not" (on live, 11-19, writers made 39 of 43 such rows not questions).
 * Its press marks each row as its own guess, so an instruction stays on the check list; a writer who wants boilerplate
 * marks the row on Requirements. A row whose own words name a duty (D-208) and that Signet guesses an instruction has its
 * own card; a duty-words row Signet guesses boilerplate goes on the not-questions card and is marked boilerplate, its own
 * guess. So the duty card is not every duty-words row. Headings order the list, so they keep their own card too.
 */
export type CardKey = "not_question" | "duty" | "heading" | "question" | "scan";

export function cardOf(g: Pick<UnsureGroup, "guess" | "reason">): CardKey {
  if (g.guess === null) return "scan";
  if (g.reason === "duty_words" && g.guess === "instruction") return "duty";
  return g.guess === "instruction" || g.guess === "boilerplate" ? "not_question" : g.guess;
}

/** One press's rows of one kind: a card's press marks each row as Signet's own guess for it. */
export interface UnsureMark {
  kind: UnsureGuess;
  requirement_ids: string[];
}

export interface UnsureCard {
  key: CardKey;
  /** What the press marks, by kind; empty for scanned words to check, where no kind press applies. */
  marks: UnsureMark[];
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

/** Each card's words: the title, what happens to the rows, and the press's name for them. */
const WORDS: Record<Exclude<CardKey, "scan">, { one: string; many: string; line: string; mark: [one: string, many: string] }> = {
  not_question: { one: "this row is not a question", many: "are not questions", line: "They get no answer. Instructions stay on the check list.", mark: ["not a question", "not questions"] },
  duty: { one: "this row is a duty for TSI, not a question", many: "are duties for TSI, not questions", line: "Instructions stay in the buyer's files and on the check list. They get no answer.", mark: ["an instruction", "instructions"] },
  heading: { one: "this row is a heading, not a question", many: "are headings, not questions", line: "Headings stay in the buyer's files and order the list. They get no answer.", mark: ["a heading", "headings"] },
  question: { one: "this row is a question", many: "are questions", line: "Signet drafts an answer for each one you mark.", mark: ["a question", "questions"] },
};

/** "Signet thinks these 218 are not questions." */
export function cardTitle(key: Exclude<CardKey, "scan">, n: number): string {
  const w = WORDS[key];
  return `Signet thinks ${n === 1 ? w.one : `these ${n} ${w.many}`}`;
}

/** "Mark 218 as not questions (the 11 below included)": the button says what it does to the rows shown first (Design MUST 2). */
export function pressWords(key: Exclude<CardKey, "scan">, n: number, lessSure: number): string {
  const [one, many] = WORDS[key].mark;
  const head = n === 1 ? `Mark it as ${one}` : `Mark ${n} as ${many}`;
  // When every row is listed below, the count already says so.
  if (!lessSure || lessSure >= n || key === "question") return head;
  return `${head} (the ${lessSure} below included)`;
}

export function startUnsure(db: Db, rfp_id: string): StartUnsure {
  const byCard = new Map<CardKey, { rowIds: string[]; lessSureIds: string[]; marks: UnsureMark[] }>();
  for (const g of unsureGroups(db, rfp_id)) {
    const key = cardOf(g);
    const at = byCard.get(key) ?? { rowIds: [], lessSureIds: [], marks: [] };
    at.rowIds.push(...g.rowIds);
    at.lessSureIds.push(...g.lessSureIds);
    if (g.guess) {
      const mark = at.marks.find((m) => m.kind === g.guess);
      if (mark) mark.requirement_ids.push(...g.rowIds);
      else at.marks.push({ kind: g.guess, requirement_ids: [...g.rowIds] });
    }
    byCard.set(key, at);
  }
  const shownIds = [...byCard.values()].flatMap((g) => g.lessSureIds.slice(0, LESS_SURE_SHOWN));
  const rows = new Map(
    (shownIds.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label, text: requirements.requirement_text }).from(requirements).where(inArray(requirements.requirement_id, shownIds)).all() : []).map((r) => [r.id, r] as const),
  );
  const cards: UnsureCard[] = [...byCard.entries()]
    .map(([key, g]): UnsureCard => {
      const n = g.rowIds.length;
      if (key === "scan") {
        return {
          key,
          marks: [],
          title: `Check the words of ${count(n, "scanned row")}`,
          line: `Scanned text can have wrong words. A person reads ${plural(n, "this row", "these rows")} against the page, then Signet can tell what ${plural(n, "it is", "they are")}.`,
          press: null,
          rowIds: g.rowIds,
          lessSure: [],
          lessSureMore: 0,
        };
      }
      const lessSure = g.lessSureIds.slice(0, LESS_SURE_SHOWN).flatMap((id) => (rows.has(id) ? [rows.get(id)!] : []));
      return { key, marks: g.marks, title: cardTitle(key, n), line: WORDS[key].line, press: pressWords(key, n, lessSure.length), rowIds: g.rowIds, lessSure, lessSureMore: g.lessSureIds.length - lessSure.length };
    })
    // Guessed groups by size, then the scanned words a person checks one at a time.
    .sort((a, b) => (a.key === "scan" ? 1 : 0) - (b.key === "scan" ? 1 : 0) || b.rowIds.length - a.rowIds.length);
  const total = cards.reduce((s, c) => s + c.rowIds.length, 0);
  return { total, guessed: cards.filter((c) => c.key !== "scan").reduce((s, c) => s + c.rowIds.length, 0), cards };
}
