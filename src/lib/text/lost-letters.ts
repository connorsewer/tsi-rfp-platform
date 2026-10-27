import fs from "node:fs";
import path from "node:path";

/**
 * D-310. Some PDFs draw Calibri's "ti", "ft" and "tti" ligatures with no Unicode behind them, so pdf.js
 * hands each over as U+FFFD: "informa�on", "so�ware", "submi�ng" (UCLA's terms, 185 of 301 rows). The
 * letters are lost, not swapped for lookalikes as in D-281, so the only way back is the word itself:
 * each gap is filled with the ligature's letters that make an English word ("informa" + "ti" + "on").
 *
 * - Only a word the list knows is filled. A gap no fill makes a word of, or one two fills could make
 *   ("sta�ng": "stating" or "staffing"), stays as it is, still marked, for a person to read.
 * - Two candidates are settled by the file: the fills its sure words used. A file whose other gaps are all
 *   "ti" reads "sta�ng" as "stating".
 * - The same printer can also print a "tt" as one "t" ("aten�on" for "attention", "writen" for "written").
 *   In a one-gap word a "t" is doubled when no fill alone makes a word. In a file whose sure fills show it
 *   drops ligatures, a lower-case word with no gap that isn't a word is mended the same way when doubling
 *   one "t" makes exactly one common word, unless it is a word itself ("later" stays, never "latter").
 * - A gap with fewer than two letters around it is a lost bullet or symbol and stays. A file with more than
 *   3,000 different gapped words has no usable text, and nothing in it is guessed at.
 * - Case follows the word: "INFORMA�ON" fills in capitals, and a gap that opens a sentence (the text's start,
 *   or after a full stop) opens it with a capital.
 */

export const LOST = "\uFFFD";
const FILLS = ["ti", "ft", "tti", "tf", "tt", "fi", "fl", "ff", "ffi", "ffl"] as const;
/** More gaps than this in one word is not a word to guess at. */
const MAX_GAPS = 3;
/** A gap with fewer letters around it is a lost bullet or symbol, not a word ("\uFFFD Provide", never "Ti Provide"). */
const MIN_LETTERS = 2;
/** Nor is a filled word shorter than this ("a\uFFFD b" never "aft b"; "le\uFFFD" is "left"). */
const MIN_WORD = 4;
/** More words with gaps than this in one file is a font with no text at all, not lost ligatures: none is guessed at. */
const MAX_PARTS = 3000;
/** The "tt" mend needs this many sure fills first: proof the file's font drops ligatures. */
const MEND_AFTER = 3;
/** Words found only in the long list rank last: a common word beats a rare one. */
const COMMON = 70;

interface Words {
  /** Every English word holding one of the fills, with how common it is (SCOWL's size, 95 for rare). */
  ranks: Map<string, number>;
  /** Words that stay as they are though doubling a "t" makes a common word. */
  keep: Set<string>;
}

let words: Words | null = null;

/** The list, `lost-letters-words.txt` (its header says where it comes from). */
function wordList(): Words {
  if (words) return words;
  const file = path.join(process.cwd(), "src/lib/text/lost-letters-words.txt");
  const out: Words = { ranks: new Map(), keep: new Set() };
  let group = "";
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("@")) group = line.slice(1);
    else if (group === "keep") out.keep.add(line);
    else out.ranks.set(line, Number(group));
  }
  return (words = out);
}

export const hasLost = (s: string | null | undefined): s is string => !!s && s.includes(LOST);

/** One word with gaps: the letters and gaps between two non-letters ("informa�on", "An�Kickback"). */
const TOKEN = /[\p{L}\uFFFD]*\uFFFD[\p{L}\uFFFD]*/gu;
/** "An�Kickback" is two words to the list. */
const PART = /(?<=\p{Ll}\uFFFD*)(?=\p{Lu})/u;

interface Candidate {
  word: string;
  rank: number;
  fills: string[];
}

function candidates(part: string, list: Words): Candidate[] {
  const gaps = [...part].filter((c) => c === LOST).length;
  if (!gaps || gaps > MAX_GAPS || part.length - gaps < MIN_LETTERS) return [];
  const out: Candidate[] = [];
  const walk = (at: string, fills: string[]) => {
    const i = at.indexOf(LOST);
    if (i === -1) {
      const rank = at.length >= MIN_WORD ? list.ranks.get(at.toLowerCase()) : undefined;
      if (rank !== undefined) out.push({ word: at, rank, fills });
      return;
    }
    for (const f of FILLS) walk(at.slice(0, i) + f + at.slice(i + 1), [...fills, f]);
  };
  walk(part, []);
  return out;
}

/** What the list says of one part: one word, several, or none. A "t" is doubled only when nothing else fits. */
function solve(part: string, list: Words): Candidate[] {
  let found = candidates(part, list);
  if (!found.length && part.split(LOST).length === 2) {
    const seen = new Set<string>();
    for (const doubled of tDoubled(part)) {
      for (const c of candidates(doubled, list)) {
        if (seen.has(c.word)) continue;
        seen.add(c.word);
        found.push(c);
      }
    }
  }
  const common = found.filter((c) => c.rank <= COMMON);
  if (common.length) found = common;
  // One spelling found two ways ("tt" + "i" and "tti") is one word.
  const byWord = new Map<string, Candidate>();
  for (const c of found) if (!byWord.has(c.word.toLowerCase())) byWord.set(c.word.toLowerCase(), c);
  return [...byWord.values()];
}

/** The word with each single "t" doubled in turn: "writen" gives "writen" with its "t" doubled, "written". */
function tDoubled(word: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < word.length; i++) {
    if (word[i].toLowerCase() !== "t" || word[i + 1]?.toLowerCase() === "t" || word[i - 1]?.toLowerCase() === "t") continue;
    out.push(word.slice(0, i + 1) + word[i] + word.slice(i + 1));
  }
  return out;
}

/** A word with no gap printed with one "t" for "tt": its one common mend, or null. */
function mendT(word: string, list: Words): string | null {
  const lower = word.toLowerCase();
  // A capital may be a name or a brand ("Twiter"), which no word list knows.
  if (word.length < 4 || word !== lower || list.ranks.has(lower) || list.keep.has(lower)) return null;
  const found = [...new Set(tDoubled(lower))].filter((d) => (list.ranks.get(d) ?? Infinity) <= COMMON);
  return found.length === 1 ? found[0] : null;
}

/** The fill in the word's own case. */
function cased(part: string, word: string, opensSentence: boolean): string {
  const letters = part.replace(/\uFFFD/g, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return word.toUpperCase();
  const out = restoreCase(part, word.toLowerCase());
  return part.startsWith(LOST) && opensSentence ? out[0].toUpperCase() + out.slice(1) : out;
}

/** Puts the file's capital letters back on the filled word, matching the letters before and after the gaps. */
function restoreCase(part: string, word: string): string {
  const out = word.split("");
  // Letters before the first gap sit at the same places.
  for (let i = 0; i < part.length && part[i] !== LOST; i++) if (part[i] !== part[i].toLowerCase()) out[i] = part[i];
  // Letters after the last gap sit at the same places from the end.
  for (let i = part.length - 1, k = out.length - 1; i >= 0 && part[i] !== LOST; i--, k--) if (part[i] !== part[i].toLowerCase()) out[k] = part[i];
  return out.join("");
}

/** A word's fill: the word the file printed, or null when no single word is sure. */
export interface WordFill {
  from: string;
  to: string | null;
}

/** Fills for every word with gaps in a set of texts that came from one file (or one RFP). */
export interface FillPlan {
  words: Map<string, string | null>;
  /** Words with no gap printed with one "t" for "tt": "writen" → "written". Only in texts that show gaps. */
  doubled: Map<string, string>;
}

/** A wrapped line or a colon opens no sentence; a text's own start does (a passage reader passes the run before as context). */
const sentenceOpens = (text: string, at: number) => /(^|[.!?]\s+)$/.test(text.slice(Math.max(0, at - 4), at));

/**
 * Reads every word with gaps in `texts` and decides each one's fill. The texts are read together so
 * the fills their sure words use can settle a word two fills would fit.
 */
export function planFills(texts: Iterable<string | null | undefined>): FillPlan {
  const all = [...texts];
  const parts = new Map<string, Candidate[]>();
  const keys = new Set<string>();
  for (const text of all) {
    if (!hasLost(text)) continue;
    for (const m of text.matchAll(TOKEN)) {
      keys.add(key(m[0], sentenceOpens(text, m.index!)));
      for (const p of m[0].split(PART)) if (p.includes(LOST) && !parts.has(p)) parts.set(p, []);
    }
  }
  if (parts.size <= MAX_PARTS) for (const p of parts.keys()) parts.set(p, solve(p, wordList()));
  const used = new Set<string>();
  for (const found of parts.values()) if (found.length === 1) for (const f of found[0].fills) used.add(f);
  const pick = (found: Candidate[]): Candidate | null => {
    if (found.length === 1) return found[0];
    const fits = found.filter((c) => c.fills.every((f) => used.has(f)));
    return fits.length === 1 ? fits[0] : null;
  };

  const plan = new Map<string, string | null>();
  for (const k of keys) {
    const opens = k.startsWith("^");
    const token = opens ? k.slice(1) : k;
    let sure = true;
    const out = token
      .split(PART)
      .map((p, i) => {
        if (!p.includes(LOST)) return p;
        const c = pick(parts.get(p)!);
        if (!c) {
          sure = false;
          return p;
        }
        return cased(p, c.word, opens && i === 0);
      })
      .join("");
    plan.set(k, sure ? out : null);
  }

  // Only a file whose sure fills show it drops ligatures has shown it prints "tt" this way.
  const doubled = new Map<string, string>();
  if ([...plan.values()].filter(Boolean).length >= MEND_AFTER) {
    const seen = new Set<string>();
    for (const text of all) {
      if (!text) continue;
      for (const [w] of text.matchAll(WORD)) {
        if (seen.has(w) || !/t/i.test(w)) continue;
        seen.add(w);
        const to = mendT(w, wordList());
        if (to) doubled.set(w, to);
      }
    }
  }
  return { words: plan, doubled };
}

/** A word with no gap, for the "tt" mend. */
const WORD = /(?<![\p{L}\uFFFD])\p{L}+(?![\p{L}\uFFFD])/gu;
/** Any word, gap or not, for writing a plan into a text. */
const ANY = /[\p{L}\uFFFD]+/gu;

const key = (token: string, opens: boolean) => (opens && token.startsWith(LOST) ? `^${token}` : token);

/** Where the text grew: for each filled word, its place in the old text and how many letters it gained. */
export interface Filled {
  text: string;
  /** Letters added in all. */
  added: number;
  /** Letters added before `at` in the old text. */
  addedBefore: (at: number) => number;
  /** The words filled, before and after ("informa�on" → "information"). */
  filled: WordFill[];
  /** Words left with their gaps. */
  unsure: string[];
}

/** Writes a plan's fills into one text. A word the plan has no sure fill for stays as it is. */
export function applyFills(text: string, plan: FillPlan): Filled {
  const shifts: Array<{ at: number; added: number }> = [];
  const filled: WordFill[] = [];
  const unsure: string[] = [];
  const out =
    hasLost(text) || plan.doubled.size
      ? text.replace(ANY, (token: string, at: number) => {
          const gap = token.includes(LOST);
          const to = gap ? plan.words.get(key(token, sentenceOpens(text, at))) : plan.doubled.get(token);
          if (!to) {
            if (gap) unsure.push(token);
            return token;
          }
          filled.push({ from: token, to });
          shifts.push({ at: at + token.length, added: to.length - token.length });
          return to;
        })
      : text;
  return {
    text: out,
    added: out.length - text.length,
    addedBefore: (at) => shifts.reduce((n, s) => (s.at <= at ? n + s.added : n), 0),
    filled,
    unsure,
  };
}

/** One text read on its own. */
export const fillLostLetters = (text: string): string => (hasLost(text) ? applyFills(text, planFills([text])).text : text);
