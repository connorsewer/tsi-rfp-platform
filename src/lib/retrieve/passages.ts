import { contentWords } from "@/lib/draft/sentences";

/**
 * D-084. Passages of a long library entry. An entry longer than PASSAGE_MIN is cut into passages of
 * about PASSAGE_CHARS at its headings and line breaks, each carrying the heading it sits under. Two
 * things read them:
 * - the meaning search (embeddings.ts) gives each passage its own vector, so a long document is
 *   found by the section that answers the question, not by an average of all of it;
 * - drafting (draft/sources.ts) reads, of an entry longer than its budget, the opening and the
 *   passages that best match the requirement, instead of the first 6,000 characters.
 * Pure and deterministic, so the drafter and the sentence check cut the same passages from the same
 * frozen text. Nothing is stored but the vectors: a passage is re-cut from the entry when needed.
 */

/** Entries longer than this (plain text) are cut into passages. */
export const PASSAGE_MIN = 2_000;
/** A passage runs to about this many characters. */
export const PASSAGE_CHARS = 1_200;

export interface EntryPassage {
  ordinal: number;
  /** The heading the passage sits under, or "" before the first heading. */
  heading: string;
  /** Offsets in the plain text. */
  start: number;
  end: number;
  text: string;
  /** The passage's text opens with its own heading line. */
  titled: boolean;
}

/** A short line with no closing punctuation, followed by more text, reads as a heading. */
function isHeading(line: string, next: string | undefined): boolean {
  const t = line.trim();
  if (!t || next === undefined) return false;
  if (/^#{1,6}\s/.test(t)) return true;
  if (t.length > 80 || t.split(/\s+/).length > 12) return false;
  if (/^(?:[•-]|\d{1,3}[.)])\s/.test(t)) return false;
  return !/[.!?,;]$/.test(t);
}

const cleanHeading = (line: string) => line.trim().replace(/^#{1,6}\s+/, "").replace(/:$/, "");

/** Cuts plain text into passages. Short text is one passage. */
export function splitPassages(plain: string, size = PASSAGE_CHARS): EntryPassage[] {
  if (!plain.trim()) return [];
  if (plain.length <= size) return [{ ordinal: 0, heading: "", start: 0, end: plain.length, text: plain, titled: false }];
  // Units: whole lines, with a line longer than a passage cut at its sentence breaks.
  const units: Array<{ start: number; end: number; heading: boolean }> = [];
  const lines = plain.split("\n");
  let offset = 0;
  lines.forEach((line, i) => {
    const start = offset;
    offset += line.length + 1;
    if (!line.trim()) return;
    if (isHeading(line, lines.slice(i + 1).find((l) => l.trim()))) return units.push({ start, end: start + line.length, heading: true });
    if (line.length <= size) return units.push({ start, end: start + line.length, heading: false });
    let from = 0;
    const breaks = [...line.matchAll(/(?<=[.!?])\s+/g)].map((m) => m.index! + m[0].length);
    breaks.push(line.length);
    let last = 0;
    for (const b of breaks) {
      if (b - from > size && last > from) {
        units.push({ start: start + from, end: start + last, heading: false });
        from = last;
      }
      while (b - from > size) {
        units.push({ start: start + from, end: start + from + size, heading: false });
        from += size;
      }
      last = b;
    }
    if (from < line.length) units.push({ start: start + from, end: start + line.length, heading: false });
  });

  const out: EntryPassage[] = [];
  let heading = "";
  type Open = { start: number; end: number; heading: string; body: boolean; titled: boolean };
  // Set through `flush` too, which the compiler's narrowing can't see: read it through `open()`.
  let cur: Open | null = null;
  const open = () => cur as Open | null;
  const flush = () => {
    const c = open();
    if (!c) return;
    const text = plain.slice(c.start, c.end).trim();
    if (text) out.push({ ordinal: out.length, heading: c.heading, start: c.start, end: c.end, text, titled: c.titled });
    cur = null;
  };
  for (const u of units) {
    if (u.heading) {
      // A heading opens a new passage; headings in a row stay together with the text under them.
      if (open()?.body) flush();
      heading = cleanHeading(plain.slice(u.start, u.end));
      const c = open();
      cur = c ? { ...c, end: u.end, heading } : { start: u.start, end: u.end, heading, body: false, titled: true };
      continue;
    }
    const o = open();
    if (o?.body && u.end - o.start > size) flush();
    const c = open();
    cur = c ? { ...c, end: u.end, body: true } : { start: u.start, end: u.end, heading, body: true, titled: false };
  }
  flush();
  return out;
}

/** Passage vectors per entry at most: a 400,000-character document gets its first 300 (about 360,000 characters). */
export const MAX_PASSAGE_VECTORS = 300;

/** The passages of an entry that get vectors: none for an entry under PASSAGE_MIN. */
export function entryPassages(plain: string): EntryPassage[] {
  return plain.length > PASSAGE_MIN ? splitPassages(plain).slice(0, MAX_PASSAGE_VECTORS) : [];
}

/** What a passage's vector is made from: the entry's title, the heading and the passage. */
export function passageEmbeddingText(title: string, p: EntryPassage): string {
  const head = p.heading && !p.titled ? `${p.heading}\n` : "";
  return `${title}\n${head}${p.text}`;
}

/**
 * Of plain text longer than `budget`, the opening passage and those that share the most content
 * words with the question, in their own order, joined with a gap mark, within `budget`. Text that
 * fits is returned whole.
 */
export function relevantSlice(plain: string, question: string, budget: number): string {
  if (plain.length <= budget) return plain;
  const passages = splitPassages(plain);
  const want = new Set(contentWords(question));
  const scored = passages.map((p) => {
    const have = new Set(contentWords(`${p.heading} ${p.text}`));
    let hit = 0;
    for (const w of want) if (have.has(w)) hit++;
    return { p, score: want.size ? hit / want.size : 0 };
  });
  const GAP = "\n…\n";
  const chosen = new Set<number>();
  let used = 0;
  const take = (p: EntryPassage) => {
    const cost = passageBlock(p).length + GAP.length;
    if (chosen.has(p.ordinal) || used + cost > budget) return;
    chosen.add(p.ordinal);
    used += cost;
  };
  if (passages[0]) take(passages[0]);
  for (const { p } of [...scored].filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.p.ordinal - b.p.ordinal)) take(p);
  // Room left goes to the passages in order, so an unmatched question still reads the opening pages.
  for (const p of passages) take(p);
  const picked = passages.filter((p) => chosen.has(p.ordinal));
  return picked.map((p, i) => (i > 0 && picked[i - 1].ordinal !== p.ordinal - 1 ? GAP : i > 0 ? "\n" : "") + passageBlock(p, i > 0 && picked[i - 1].heading === p.heading && picked[i - 1].ordinal === p.ordinal - 1)).join("").slice(0, budget);
}

/** A passage as the drafter reads it: under its heading when the passage doesn't open with it. */
function passageBlock(p: EntryPassage, sameSection = false): string {
  return p.heading && !sameSection && !p.titled ? `${p.heading}\n${p.text}` : p.text;
}
